import { sql } from 'drizzle-orm'
import { getDb } from '@/lib/db/drizzle'
import type { KbUrlSite } from '@/lib/db/queries/kb-url-sites'
import { pageCapRoomForSite } from '@/lib/db/queries/kb-url-sites'
import { assertKbSyncJobOwned, updateKbSyncJobProgress } from '@/lib/db/queries/kb-sync-jobs'
import { reservePages } from '@/lib/db/queries/kb-scrape-usage'
import { logScrapeError } from '@/lib/ingest/scrape-errors'
import {
  dropMirrors,
  escapeRegExp,
  hasNonHtmlExtension,
  inScope,
  isExcludedPath,
  MAX_URL_CHARS,
} from '@/lib/ingest/site/scope'
import { CRAWL_OPTIONS_BASE, scrapeClient } from '@/lib/ingest/site/scrape-client'
import { assertImportableUrl, filterImportableUrls, type ValidatedImportUrl } from '@/lib/ingest/url-validation'
import { CRAWL_FALLBACK_INTERVAL_MS, CRAWL_FALLBACK_MAX_PAGES, siteLimitsForOrg } from '@/lib/kb/site-limits'
import { logger } from '@/lib/logger'
import { MOCK_EXTERNALS } from '@/lib/mock-mode'

const MOD = 'ingest/site/discover'
export const MAP_LIMIT = 100_000
/** A crawl is stored as a batch row whose remote id starts with this, so the scraper can tell it from a batch scrape. */
export const CRAWL_REMOTE_PREFIX = 'crawl:'

/**
 * The addresses of a site worth importing, from everything a discovery call
 * returned: on the site's host and under its path, not in a section that
 * holds comments or lists, not a file download, with translated and older
 * copies of a page dropped, and only addresses that resolve to the public
 * internet. Sorted, in canonical form.
 */
export async function selectSiteUrls(
  urls: string[],
  site: { host: string; pathPrefix: string },
  opts: { resolveDns?: boolean } = {},
): Promise<{ urls: ValidatedImportUrl[]; inScope: number }> {
  const inside = urls.filter((url) => url.length <= MAX_URL_CHARS && inScope(url, site))
  const eligible = inside.filter((url) => {
    const path = new URL(url).pathname
    const below = site.pathPrefix === '/' ? path : path.slice(site.pathPrefix.length)
    return !isExcludedPath(below) && !hasNonHtmlExtension(path)
  })
  const { kept } = dropMirrors(eligible, site.pathPrefix)
  const { allowed } = await filterImportableUrls(kept, { resolveDns: opts.resolveDns })
  return { urls: [...allowed].sort(), inScope: inside.length }
}

export interface DiscoverResult {
  /** Pages the site now holds. */
  total: number
  /** Pages added by this run. */
  added: number
  /** A crawl was started to find pages the site map did not list. */
  crawl?: { seq: number; remoteId: string }
  noPagesReason?: 'none_in_scope'
}

type Job = { id: number; attempt: number }

/**
 * Find the pages of a site and record them as waiting to be read. The site's
 * map lists the addresses; when it is full, or nothing in it belongs to the
 * site, a crawl is started instead (at most once a week) and its pages are
 * collected later. Pages the workspace already imported are marked imported.
 */
export async function discoverSite(job: Job, site: KbUrlSite): Promise<DiscoverResult> {
  const root = await assertImportableUrl(site.rootUrl, { resolveDns: !MOCK_EXTERNALS })
  const client = scrapeClient()

  let links: string[]
  try {
    const map = await client.map(root, {
      limit: MAP_LIMIT,
      sitemap: 'include',
      includeSubdomains: false,
      ignoreQueryParameters: true,
      timeout: 120_000,
    })
    links = (map.links ?? []).map((link) => link.url).filter(Boolean)
  } catch (err) {
    logScrapeError(err, { orgId: site.orgId, siteId: site.id, stage: 'map' })
    throw err
  }

  const limits = await siteLimitsForOrg(site.orgId)
  const cap = await pageCapRoomForSite(getDb(), site.orgId, site.id, limits.pageCap)
  const selected = await selectSiteUrls(links, site, { resolveDns: !MOCK_EXTERNALS })

  let crawl: DiscoverResult['crawl']
  let crawlPages = 0
  if ((links.length >= MAP_LIMIT || selected.urls.length === 0) && cap > 0) {
    const started = await startCrawlFallback(job, site, root, cap, limits)
    if (started) {
      crawl = { seq: started.seq, remoteId: started.remoteId }
      crawlPages = started.granted
    }
  }

  const stored = await storePages(job, site, selected.urls, cap, crawlPages)
  logger.info('site discovery finished', {
    module: MOD,
    siteId: site.id,
    discovered: links.length,
    inScope: selected.inScope,
    kept: selected.urls.length,
  })
  return {
    total: stored.total,
    added: stored.added,
    ...(crawl && { crawl }),
    ...(stored.total === 0 && !crawl && { noPagesReason: 'none_in_scope' as const }),
  }
}

async function startCrawlFallback(
  job: Job,
  site: KbUrlSite,
  root: ValidatedImportUrl,
  cap: number,
  limits: Awaited<ReturnType<typeof siteLimitsForOrg>>,
): Promise<{ seq: number; remoteId: string; granted: number } | null> {
  const reserved = await getDb().transaction(async (tx) => {
    await assertKbSyncJobOwned(tx, job.id, job.attempt)
    const [row] = (await tx.execute(sql`
      SELECT (last_crawl_fallback_at IS NULL
        OR last_crawl_fallback_at < now() - make_interval(secs => ${CRAWL_FALLBACK_INTERVAL_MS / 1000})) AS stale
      FROM kb_url_sites WHERE id = ${site.id} AND org_id = ${site.orgId} FOR UPDATE
    `)) as unknown as { stale: boolean }[]
    if (!row?.stale) return null
    const { granted } = await reservePages(tx, site.orgId, Math.min(cap, CRAWL_FALLBACK_MAX_PAGES), {
      org: limits.dailyPages,
      platform: limits.platformDailyPages,
    })
    if (granted === 0) return null
    const [seqRow] = (await tx.execute(sql`
      UPDATE kb_url_sites SET batch_seq = batch_seq + 1 WHERE id = ${site.id} AND org_id = ${site.orgId} RETURNING batch_seq
    `)) as unknown as { batch_seq: number }[]
    await tx.execute(sql`
      INSERT INTO kb_url_batches (site_id, seq, status, started_at) VALUES (${site.id}, ${seqRow.batch_seq}, 'reserved', now())
    `)
    return { seq: seqRow.batch_seq, granted }
  })
  if (!reserved) return null

  try {
    const includePaths = site.pathPrefix === '/' ? undefined : [`^${escapeRegExp(site.pathPrefix)}(/|$)`]
    const started = await scrapeClient().startCrawl(root, {
      ...CRAWL_OPTIONS_BASE,
      ...(includePaths && { includePaths }),
      limit: reserved.granted,
    })
    await getDb().transaction(async (tx) => {
      await tx.execute(sql`
        UPDATE kb_url_batches SET remote_id = ${CRAWL_REMOTE_PREFIX + started.id}, status = 'running', last_progress_at = now()
        WHERE site_id = ${site.id} AND seq = ${reserved.seq}
      `)
      await tx.execute(sql`UPDATE kb_url_sites SET last_crawl_fallback_at = now() WHERE id = ${site.id} AND org_id = ${site.orgId}`)
    })
    return { seq: reserved.seq, remoteId: started.id, granted: reserved.granted }
  } catch (err) {
    logScrapeError(err, { orgId: site.orgId, siteId: site.id, seq: reserved.seq, stage: 'crawl' })
    await getDb().execute(sql`UPDATE kb_url_batches SET status = 'abandoned' WHERE site_id = ${site.id} AND seq = ${reserved.seq}`)
    return null
  }
}

async function storePages(
  job: Job,
  site: KbUrlSite,
  selected: string[],
  cap: number,
  crawlPages: number,
): Promise<{ total: number; added: number }> {
  const { total, added, ingested } = await getDb().transaction(async (tx) => {
    await assertKbSyncJobOwned(tx, job.id, job.attempt)
    const existing = (await tx.execute(sql`
      SELECT url FROM kb_url_pages WHERE site_id = ${site.id} AND org_id = ${site.orgId}
    `)) as unknown as { url: string }[]
    const have = new Set(existing.map((row) => row.url))
    const fresh = selected.filter((url) => !have.has(url)).slice(0, Math.max(0, cap - have.size))

    if (fresh.length > 0) {
      await tx.execute(sql`
        INSERT INTO kb_url_pages (org_id, site_id, url)
        SELECT ${site.orgId}, ${site.id}, u FROM unnest(${sql.param(fresh)}::text[]) AS u
        ON CONFLICT (site_id, url) DO UPDATE SET last_seen_at = now()
      `)
    }
    const seen = selected.filter((url) => have.has(url))
    if (seen.length > 0) {
      await tx.execute(sql`
        UPDATE kb_url_pages SET last_seen_at = now()
        WHERE site_id = ${site.id} AND org_id = ${site.orgId} AND url = ANY(${sql.param(seen)}::text[])
      `)
    }
    // A page the workspace already imported on its own is adopted, not read again.
    await tx.execute(sql`
      UPDATE kb_url_pages p SET status = 'ingested', source_id = s.id, ingested_at = now()
      FROM kb_sources s
      WHERE p.site_id = ${site.id} AND p.org_id = ${site.orgId} AND p.status = 'pending' AND p.source_id IS NULL
        AND s.org_id = ${site.orgId} AND s.file_type = 'url' AND s.filename = p.url
    `)
    const pagesTotal = have.size + fresh.length
    await tx.execute(sql`
      UPDATE kb_url_sites SET
        pages_found = ${pagesTotal},
        page_cap = LEAST(${cap}::int, GREATEST(${pagesTotal}::int, ${crawlPages}::int)),
        last_mapped_at = now(),
        updated_at = now()
      WHERE id = ${site.id} AND org_id = ${site.orgId}
    `)
    const [done] = (await tx.execute(sql`
      SELECT count(*)::int AS n FROM kb_url_pages WHERE site_id = ${site.id} AND org_id = ${site.orgId} AND status = 'ingested'
    `)) as unknown as { n: number }[]
    return { total: pagesTotal, added: fresh.length, ingested: done?.n ?? 0 }
  })
  await updateKbSyncJobProgress(job.id, job.attempt, ingested, total || crawlPages)
  return { total, added }
}
