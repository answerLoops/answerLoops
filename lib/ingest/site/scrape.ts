import { createHash } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { getDb } from '@/lib/db/drizzle'
import { assertKbSyncJobOwned } from '@/lib/db/queries/kb-sync-jobs'
import { effectivePageCap, type KbUrlSite } from '@/lib/db/queries/kb-url-sites'
import { getInstallId, reservePages } from '@/lib/db/queries/kb-scrape-usage'
import { assertEmbeddingAvailable } from '@/lib/ai/embed'
import { logScrapeError } from '@/lib/ingest/scrape-errors'
import { cleanStoredMarkdown, cleanTitle, isMostlyText, MAX_SCRAPED_MARKDOWN_CHARS } from '@/lib/ingest/site/page-content'
import { CRAWL_REMOTE_PREFIX, selectSiteUrls } from '@/lib/ingest/site/discover'
import { inScope } from '@/lib/ingest/site/scope'
import { scrapeClient, SCRAPE_OPTIONS } from '@/lib/ingest/site/scrape-client'
import { assertImportableUrl, parseImportUrl } from '@/lib/ingest/url-validation'
import { MAX_CONCURRENCY_PER_HOST, MAX_LIFETIME_SCRAPE_ATTEMPTS, MAX_SCRAPE_ATTEMPTS, siteLimitsForOrg } from '@/lib/kb/site-limits'
import { MOCK_EXTERNALS } from '@/lib/mock-mode'
import { logger } from '@/lib/logger'
import type { Document } from '@mendable/firecrawl-js'

const MOD = 'ingest/site/scrape'
const STALL_MS = 5 * 60_000
const RESULTS_EXPIRE_MS = 23 * 60 * 60_000

type Job = { id: number; attempt: number; org_id: number }
const rowsOf = <T>(result: unknown) => result as T[]

/** Pages one batch reads at the same time on one host: the account's total split across running site jobs, capped per host. */
export function concurrencyFor(activeSiteJobs: number, env: Readonly<Record<string, string | undefined>> = process.env): number | undefined {
  const raw = env.FIRECRAWL_MAX_CONCURRENCY?.trim()
  if (!raw) return undefined
  const total = Number(raw)
  if (!Number.isSafeInteger(total) || total < 1) return undefined
  return Math.min(MAX_CONCURRENCY_PER_HOST, Math.max(1, Math.floor(total / Math.max(1, activeSiteJobs))))
}

/** How many pages one batch holds: ten per concurrent read, between 50 and 500. */
export function batchSize(concurrency: number | undefined): number {
  return Math.min(500, Math.max(50, (concurrency ?? 5) * 10))
}

/** A version-5 UUID that is the same for one install, site and batch, so a repeated start request is recognised. */
export function idempotencyKeyFor(installId: string, siteId: number, seq: number): string {
  const hash = createHash('sha1')
    .update(Buffer.from(installId.replaceAll('-', ''), 'hex'))
    .update(`kb-site-${siteId}-${seq}`)
    .digest()
  hash[6] = (hash[6] & 0x0f) | 0x50
  hash[8] = (hash[8] & 0x3f) | 0x80
  const hex = hash.subarray(0, 16).toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
}

export type StartedBatch = { seq: number } | { wait: 'org' | 'platform' } | null

/**
 * Pick the next group of waiting pages, charge them to today's allowance and
 * mark them as being read in one transaction, then ask the scraper to read
 * them. A batch that was reserved but never started (a restart in between) is
 * started again with the same key, so it is neither charged nor sent twice.
 */
export async function startNextBatch(job: Job, site: KbUrlSite, concurrency: number | undefined): Promise<StartedBatch> {
  await assertImportableUrl(site.rootUrl, { resolveDns: !MOCK_EXTERNALS })
  await assertEmbeddingAvailable(site.orgId)
  const limits = await siteLimitsForOrg(site.orgId)
  const cap = await effectivePageCap(site)

  type Planned = { seq: number; urls: string[] } | { wait: 'org' | 'platform' } | null
  const planned = await getDb().transaction(async (tx): Promise<Planned> => {
    await assertKbSyncJobOwned(tx, job.id, job.attempt)
    const [pending] = rowsOf<{ seq: number }>(await tx.execute(sql`
      SELECT seq FROM kb_url_batches WHERE site_id = ${site.id} AND status = 'reserved' ORDER BY seq LIMIT 1 FOR UPDATE
    `))
    if (pending) {
      const urls = rowsOf<{ url: string }>(await tx.execute(sql`
        SELECT url FROM kb_url_pages WHERE site_id = ${site.id} AND org_id = ${site.orgId} AND batch_seq = ${pending.seq} AND status = 'scraping' ORDER BY id
      `)).map((row) => row.url)
      return { seq: pending.seq, urls }
    }

    const [counted] = rowsOf<{ n: number }>(await tx.execute(sql`
      SELECT count(*)::int AS n FROM kb_url_pages
      WHERE site_id = ${site.id} AND org_id = ${site.orgId} AND status IN ('scraping', 'scraped', 'ingested')
    `))
    const room = Math.max(0, cap - (counted?.n ?? 0))
    if (room === 0) {
      await tx.execute(sql`
        UPDATE kb_url_pages SET status = 'over_cap', markdown = NULL, title = NULL
        WHERE site_id = ${site.id} AND org_id = ${site.orgId} AND status = 'pending'
      `)
      return null
    }
    const picked = rowsOf<{ id: number; url: string }>(await tx.execute(sql`
      SELECT id, url FROM kb_url_pages
      WHERE site_id = ${site.id} AND org_id = ${site.orgId}
        AND (status = 'pending' OR (status = 'failed' AND scrape_attempts < ${MAX_SCRAPE_ATTEMPTS} AND lifetime_scrape_attempts < ${MAX_LIFETIME_SCRAPE_ATTEMPTS}))
      ORDER BY id LIMIT ${Math.min(batchSize(concurrency), room)} FOR UPDATE SKIP LOCKED
    `))
    if (picked.length === 0) return null

    const { granted, blockedBy } = await reservePages(tx, site.orgId, picked.length, {
      org: limits.dailyPages,
      platform: limits.platformDailyPages,
    })
    if (granted === 0) return { wait: blockedBy ?? ('org' as const) }
    const use = picked.slice(0, granted)
    const [seqRow] = rowsOf<{ batch_seq: number }>(await tx.execute(sql`
      UPDATE kb_url_sites SET batch_seq = batch_seq + 1 WHERE id = ${site.id} AND org_id = ${site.orgId} RETURNING batch_seq
    `))
    await tx.execute(sql`
      UPDATE kb_url_pages SET status = 'scraping', batch_seq = ${seqRow.batch_seq}, lifetime_scrape_attempts = lifetime_scrape_attempts + 1
      WHERE site_id = ${site.id} AND org_id = ${site.orgId} AND id = ANY(${sql.param(use.map((p) => p.id))}::int[])
    `)
    await tx.execute(sql`
      INSERT INTO kb_url_batches (site_id, seq, status, started_at) VALUES (${site.id}, ${seqRow.batch_seq}, 'reserved', now())
    `)
    return { seq: seqRow.batch_seq, urls: use.map((p) => p.url) }
  })
  if (!planned) return null
  if ('wait' in planned) return planned

  const idempotencyKey = idempotencyKeyFor(await getInstallId(), site.id, planned.seq)
  try {
    const started = await scrapeClient().startBatchScrape(planned.urls, {
      options: SCRAPE_OPTIONS,
      ...(concurrency !== undefined && { maxConcurrency: concurrency }),
      ignoreInvalidURLs: true,
      idempotencyKey,
    })
    await getDb().execute(sql`
      UPDATE kb_url_batches SET remote_id = ${started.id}, status = 'running', started_at = now(), last_progress_at = now()
      WHERE site_id = ${site.id} AND seq = ${planned.seq}
    `)
    return { seq: planned.seq }
  } catch (err) {
    logScrapeError(err, { orgId: site.orgId, siteId: site.id, seq: planned.seq, stage: 'batch' })
    // The pages go back to waiting; they stay charged for this attempt.
    await getDb().transaction(async (tx) => {
      await tx.execute(sql`
        UPDATE kb_url_pages SET status = 'pending', batch_seq = NULL
        WHERE site_id = ${site.id} AND org_id = ${site.orgId} AND batch_seq = ${planned.seq} AND status = 'scraping'
      `)
      await tx.execute(sql`UPDATE kb_url_batches SET status = 'abandoned' WHERE site_id = ${site.id} AND seq = ${planned.seq}`)
    })
    if ((err as { status?: number })?.status === 409) return null
    throw err
  }
}

/** Ask the scraper how a batch is going. A batch whose count has not moved for five minutes is stalled. */
export async function pollBatch(site: KbUrlSite, seq: number): Promise<'running' | 'done' | 'stalled'> {
  const [batch] = rowsOf<{ remote_id: string | null; status: string; completed: number; idle: boolean }>(await getDb().execute(sql`
    SELECT remote_id, status, completed, (now() - COALESCE(last_progress_at, started_at) > make_interval(secs => ${STALL_MS / 1000})) AS idle
    FROM kb_url_batches WHERE site_id = ${site.id} AND seq = ${seq}
  `))
  if (!batch?.remote_id || batch.status !== 'running') return batch?.status === 'done' || batch?.status === 'abandoned' ? 'done' : 'running'
  let job
  try {
    job = await scrapeClient().getBatchScrapeStatus(batch.remote_id, { autoPaginate: false })
  } catch (err) {
    logScrapeError(err, { orgId: site.orgId, siteId: site.id, seq, stage: 'status' })
    return batch.idle ? 'stalled' : 'running'
  }
  if (job.status !== 'scraping') return 'done'
  if (job.completed > batch.completed) {
    await getDb().execute(sql`
      UPDATE kb_url_batches SET completed = ${job.completed}, last_progress_at = now() WHERE site_id = ${site.id} AND seq = ${seq}
    `)
    return 'running'
  }
  return batch.idle ? 'stalled' : 'running'
}

const GENERIC_FAILURE = 'This page could not be read'

type PageRow = { id: number; url: string }
type Counts = { scraped: number; failed: number; skipped: number }

/** The documents of a results page, one page at a time, following the scraper's own `next` link. */
export async function fetchResultsPage(next: string): Promise<{ data: Document[]; next: string | null }> {
  const base = new URL(process.env.FIRECRAWL_API_URL || 'https://api.firecrawl.dev')
  const target = new URL(next)
  if (target.origin !== base.origin) throw new Error('Results link points to another origin')
  const res = await fetch(target, { headers: { Authorization: `Bearer ${process.env.FIRECRAWL_API_KEY}` } })
  if (!res.ok) throw new Error(`Results request failed with status ${res.status}`)
  const body = (await res.json()) as { data?: Document[]; next?: string | null }
  return { data: body.data ?? [], next: body.next ?? null }
}

function canonical(raw: string | undefined): string | null {
  if (!raw) return null
  try {
    return parseImportUrl(raw).url.href
  } catch {
    return null
  }
}

/** Store the outcome of each document that belongs to the batch; anything else is ignored. */
async function recordDocuments(site: KbUrlSite, seq: number, docs: Document[], counts: Counts): Promise<void> {
  const owned = rowsOf<PageRow>(await getDb().execute(sql`
    SELECT id, url FROM kb_url_pages WHERE site_id = ${site.id} AND org_id = ${site.orgId} AND batch_seq = ${seq} AND status = 'scraping'
  `))
  const byUrl = new Map(owned.map((row) => [row.url, row.id]))
  const siteUrls = rowsOf<{ url: string }>(await getDb().execute(sql`
    SELECT url FROM kb_url_pages WHERE site_id = ${site.id} AND org_id = ${site.orgId}
  `))
  const known = new Set(siteUrls.map((row) => row.url))

  const fail = (id: number, status: 'failed' | 'skipped', note: string) =>
    getDb().execute(sql`
      UPDATE kb_url_pages SET status = ${status}, last_error = ${note}, markdown = NULL, title = NULL, scrape_attempts = scrape_attempts + 1
      WHERE id = ${id} AND org_id = ${site.orgId} AND status = 'scraping'
    `)

  for (const doc of docs) {
    const own = canonical(doc.metadata?.sourceURL)
    const id = own ? byUrl.get(own) : undefined
    if (!own || id === undefined) continue
    byUrl.delete(own)

    const finalUrl = canonical(doc.metadata?.url)
    if (finalUrl && finalUrl !== own) {
      if (!inScope(finalUrl, site)) {
        await fail(id, 'skipped', 'This page moved to another address')
        counts.skipped++
        continue
      }
      if (known.has(finalUrl)) {
        await fail(id, 'skipped', 'Another page of this site has the same address')
        counts.skipped++
        continue
      }
    }
    const status = doc.metadata?.statusCode
    const markdown = doc.markdown ?? ''
    if ((status !== undefined && status >= 400) || markdown === '' || markdown.length > MAX_SCRAPED_MARKDOWN_CHARS) {
      await fail(id, 'failed', GENERIC_FAILURE)
      counts.failed++
      continue
    }
    if (!isMostlyText(markdown)) {
      await fail(id, 'skipped', 'This page has no readable text')
      counts.skipped++
      continue
    }
    const stored = cleanStoredMarkdown(markdown)
    await getDb().execute(sql`
      UPDATE kb_url_pages SET
        status = 'scraped', markdown = ${stored}, title = ${cleanTitle(doc.metadata?.title)},
        content_hash = ${createHash('sha256').update(stored).digest('hex')}, scraped_at = now(), last_error = NULL
      WHERE id = ${id} AND org_id = ${site.orgId} AND status = 'scraping'
    `)
    counts.scraped++
  }
}

/**
 * Save the results of a finished or stalled batch, one response page at a
 * time, so a very large batch is never held in memory. Pages the scraper did
 * not return go back to waiting, or fail once they have been tried three times.
 */
export async function collectBatch(site: KbUrlSite, seq: number): Promise<Counts> {
  const counts: Counts = { scraped: 0, failed: 0, skipped: 0 }
  const [batch] = rowsOf<{ remote_id: string | null; status: string; expired: boolean }>(await getDb().execute(sql`
    SELECT remote_id, status, (started_at IS NOT NULL AND now() - started_at > make_interval(secs => ${RESULTS_EXPIRE_MS / 1000})) AS expired
    FROM kb_url_batches WHERE site_id = ${site.id} AND seq = ${seq}
  `))
  if (!batch || batch.status === 'done' || batch.status === 'abandoned') return counts

  const client = scrapeClient()
  if (batch.expired || !batch.remote_id) {
    await resetBatch(site, seq, 'abandoned')
    return counts
  }
  try {
    const first = await client.getBatchScrapeStatus(batch.remote_id, { autoPaginate: false })
    await recordDocuments(site, seq, first.data ?? [], counts)
    let next = first.next ?? null
    while (next) {
      const page = await fetchResultsPage(next)
      await recordDocuments(site, seq, page.data, counts)
      next = page.next
    }
    if (first.status === 'scraping') await client.cancelBatchScrape(batch.remote_id).catch((err) => logScrapeError(err, { orgId: site.orgId, siteId: site.id, seq, stage: 'collect' }))
    const errors = await client.getBatchScrapeErrors(batch.remote_id).catch(() => ({ errors: [] }))
    for (const entry of errors.errors ?? []) {
      const id = rowsOf<PageRow>(await getDb().execute(sql`
        SELECT id, url FROM kb_url_pages WHERE site_id = ${site.id} AND org_id = ${site.orgId} AND batch_seq = ${seq} AND status = 'scraping' AND url = ${canonical(entry.url) ?? ''}
      `))[0]?.id
      if (id !== undefined) {
        await getDb().execute(sql`
          UPDATE kb_url_pages SET status = 'failed', last_error = ${GENERIC_FAILURE}, markdown = NULL, title = NULL, scrape_attempts = scrape_attempts + 1
          WHERE id = ${id} AND org_id = ${site.orgId}
        `)
        counts.failed++
      }
    }
  } catch (err) {
    logScrapeError(err, { orgId: site.orgId, siteId: site.id, seq, stage: 'collect' })
    throw err
  }
  await resetBatch(site, seq, 'done', counts.scraped + counts.failed + counts.skipped)
  return counts
}

/** Close a batch. Pages it never returned wait again, or fail after three attempts. */
async function resetBatch(site: KbUrlSite, seq: number, status: 'done' | 'abandoned', completed?: number): Promise<void> {
  await getDb().transaction(async (tx) => {
    await tx.execute(sql`
      UPDATE kb_url_pages SET
        scrape_attempts = scrape_attempts + 1,
        status = CASE WHEN scrape_attempts + 1 >= ${MAX_SCRAPE_ATTEMPTS} THEN 'failed' ELSE 'pending' END,
        last_error = CASE WHEN scrape_attempts + 1 >= ${MAX_SCRAPE_ATTEMPTS} THEN ${GENERIC_FAILURE} ELSE last_error END,
        batch_seq = CASE WHEN scrape_attempts + 1 >= ${MAX_SCRAPE_ATTEMPTS} THEN batch_seq ELSE NULL END
      WHERE site_id = ${site.id} AND org_id = ${site.orgId} AND batch_seq = ${seq} AND status = 'scraping'
    `)
    await tx.execute(sql`
      UPDATE kb_url_batches SET status = ${status}, completed = COALESCE(${completed ?? null}::int, completed)
      WHERE site_id = ${site.id} AND seq = ${seq}
    `)
  })
}

/**
 * Save the pages a crawl found. Each document goes through the same checks as
 * a batch result and the same address selection as discovery, then is stored
 * as read, so a crawled page is never scraped a second time.
 */
export async function collectCrawl(site: KbUrlSite, remoteId: string): Promise<{ scraped: number; skipped: number }> {
  const client = scrapeClient()
  const counts = { scraped: 0, skipped: 0 }
  const cap = await effectivePageCap(site)

  const store = async (docs: Document[]) => {
    for (const doc of docs) {
      const address = canonical(doc.metadata?.url) ?? canonical(doc.metadata?.sourceURL)
      const markdown = doc.markdown ?? ''
      const status = doc.metadata?.statusCode
      const final = canonical(doc.metadata?.url)
      if (!address || !inScope(address, site) || (final && !inScope(final, site)) ||
        (status !== undefined && status >= 400) || markdown === '' || markdown.length > MAX_SCRAPED_MARKDOWN_CHARS || !isMostlyText(markdown)) {
        counts.skipped++
        continue
      }
      const { urls } = await selectSiteUrls([address], site, { resolveDns: !MOCK_EXTERNALS })
      if (urls.length === 0) {
        counts.skipped++
        continue
      }
      const stored = cleanStoredMarkdown(markdown)
      const saved = rowsOf<{ id: number }>(await getDb().execute(sql`
        INSERT INTO kb_url_pages (org_id, site_id, url, status, markdown, title, content_hash, scraped_at)
        SELECT ${site.orgId}, ${site.id}, ${urls[0]}, 'scraped', ${stored}, ${cleanTitle(doc.metadata?.title)},
          ${createHash('sha256').update(stored).digest('hex')}, now()
        WHERE (SELECT count(*) FROM kb_url_pages WHERE site_id = ${site.id} AND org_id = ${site.orgId}) < ${cap}
          OR EXISTS (SELECT 1 FROM kb_url_pages WHERE site_id = ${site.id} AND org_id = ${site.orgId} AND url = ${urls[0]})
        ON CONFLICT (site_id, url) DO UPDATE SET
          status = 'scraped', markdown = EXCLUDED.markdown, title = EXCLUDED.title, content_hash = EXCLUDED.content_hash, scraped_at = now(), last_error = NULL
        WHERE kb_url_pages.status IN ('pending', 'failed', 'scraping', 'over_cap')
        RETURNING id
      `))
      if (saved.length > 0) counts.scraped++
      else counts.skipped++
    }
  }

  try {
    const first = await client.getCrawlStatus(remoteId, { autoPaginate: false })
    await store(first.data ?? [])
    let next = first.next ?? null
    while (next) {
      const page = await fetchResultsPage(next)
      await store(page.data)
      next = page.next
    }
  } catch (err) {
    logScrapeError(err, { orgId: site.orgId, siteId: site.id, stage: 'collect' })
    throw err
  }
  await getDb().execute(sql`
    UPDATE kb_url_batches SET status = 'done', completed = ${counts.scraped + counts.skipped}
    WHERE site_id = ${site.id} AND remote_id = ${CRAWL_REMOTE_PREFIX + remoteId}
  `)
  await getDb().execute(sql`
    UPDATE kb_url_sites SET pages_found = (SELECT count(*) FROM kb_url_pages WHERE site_id = ${site.id} AND org_id = ${site.orgId}), updated_at = now()
    WHERE id = ${site.id} AND org_id = ${site.orgId}
  `)
  logger.info('site crawl collected', { module: MOD, siteId: site.id, ...counts })
  return counts
}
