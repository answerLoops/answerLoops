import { sql } from 'drizzle-orm'
import { getDb } from '@/lib/db/drizzle'
import {
  finishKbSyncJob,
  getKbSyncJob,
  isKbSyncCancelRequested,
  requeueKbSyncJob,
  updateKbSyncJobProgress,
} from '@/lib/db/queries/kb-sync-jobs'
import { getSiteForOrg, type KbUrlSite } from '@/lib/db/queries/kb-url-sites'
import { deleteSiteInBatches, requestSiteDeletion } from '@/lib/ingest/site/delete-site'
import { CRAWL_REMOTE_PREFIX, discoverSite } from '@/lib/ingest/site/discover'
import { ingestScrapedPages } from '@/lib/ingest/site/ingest'
import { collectBatch, collectCrawl, concurrencyFor, pollBatch, startNextBatch } from '@/lib/ingest/site/scrape'
import { scrapeClient } from '@/lib/ingest/site/scrape-client'
import { logScrapeError } from '@/lib/ingest/scrape-errors'
import { KbSyncLeaseLostError, KbSyncUserError } from '@/lib/kb-sync/errors'
import { canarySummaryLine } from '@/lib/kb/canary'
import { runCanaries } from '@/lib/kb/canary-runner'
import {
  MAX_LIFETIME_SCRAPE_ATTEMPTS,
  MAX_SCRAPE_ATTEMPTS,
  nextUtcDay,
  readSiteImportBudgets,
  SiteImportNotConfiguredError,
} from '@/lib/kb/site-limits'
import { logger } from '@/lib/logger'

const MOD = 'ingest/site/run-slice'

/** The most time one slice may use, canaries included. */
export const SLICE_MS = 4 * 60_000
// Left at the end of a slice for the final canary check.
const CANARY_RESERVE_MS = 60_000
/** How long pages already scraped may keep being imported after a cancel. */
export const CANCEL_INGEST_MS = 15_000
const POLL_MS = 5_000
const MAX_BATCHES_IN_FLIGHT = 2
const CRAWL_GIVE_UP_MS = 20 * 60_000
const EMBEDDING_BACKOFF_MINUTES = [1, 5, 15]

export const NO_PAGES_MESSAGE = 'No pages were found at this address. If it redirects to another address, import that address instead.'
export const NOTHING_IMPORTED_MESSAGE = 'None of the pages at this address could be imported. Check that the address opens in a browser, then try again.'
export const WAITING_MESSAGE = "Today's page allowance is used up. The import carries on tomorrow."
export const KB_FULL_MESSAGE = 'The knowledge base is full. Delete some articles to import more.'

export type SliceResult = { done: boolean; cancelled: boolean; created: number; failed: number; detail?: string }

type Counts = {
  waiting: number
  scraping: number
  scraped: number
  ingested: number
  skipped: number
  failed: number
  over_cap: number
  articles: number
}

const rowsOf = <T>(result: unknown) => result as T[]

async function countPages(site: KbUrlSite): Promise<Counts> {
  const [row] = rowsOf<Counts>(await getDb().execute(sql`
    SELECT
      count(*) FILTER (WHERE status = 'pending' OR (status = 'failed' AND scrape_attempts < ${MAX_SCRAPE_ATTEMPTS} AND lifetime_scrape_attempts < ${MAX_LIFETIME_SCRAPE_ATTEMPTS}))::int AS waiting,
      count(*) FILTER (WHERE status = 'scraping')::int AS scraping,
      count(*) FILTER (WHERE status = 'scraped')::int AS scraped,
      count(*) FILTER (WHERE status = 'ingested')::int AS ingested,
      count(*) FILTER (WHERE status = 'skipped')::int AS skipped,
      count(*) FILTER (WHERE status = 'failed' AND NOT (scrape_attempts < ${MAX_SCRAPE_ATTEMPTS} AND lifetime_scrape_attempts < ${MAX_LIFETIME_SCRAPE_ATTEMPTS}))::int AS failed,
      count(*) FILTER (WHERE status = 'over_cap')::int AS over_cap,
      COALESCE(sum(chunk_count) FILTER (WHERE status = 'ingested'), 0)::int AS articles
    FROM kb_url_pages WHERE site_id = ${site.id} AND org_id = ${site.orgId}
  `))
  return row
}

type OpenBatch = { seq: number; remote_id: string | null; status: string; started_ms: number | null }

async function openBatches(site: KbUrlSite): Promise<OpenBatch[]> {
  // A reserved batch that holds no pages was never started and has nothing to resume.
  await getDb().execute(sql`
    UPDATE kb_url_batches b SET status = 'abandoned'
    WHERE b.site_id = ${site.id} AND b.status = 'reserved' AND b.remote_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM kb_url_pages p WHERE p.site_id = b.site_id AND p.org_id = ${site.orgId} AND p.batch_seq = b.seq AND p.status = 'scraping')
  `)
  return rowsOf<OpenBatch>(await getDb().execute(sql`
    SELECT seq, remote_id, status, (extract(epoch FROM started_at) * 1000)::float8 AS started_ms
    FROM kb_url_batches WHERE site_id = ${site.id} AND status IN ('reserved', 'running') ORDER BY seq
  `))
}

const isCrawl = (batch: OpenBatch) => batch.remote_id?.startsWith(CRAWL_REMOTE_PREFIX) ?? false

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve()
    const timer = setTimeout(resolve, ms)
    signal?.addEventListener('abort', () => { clearTimeout(timer); resolve() }, { once: true })
  })
}

async function activeSiteJobs(): Promise<number> {
  const [row] = rowsOf<{ n: number }>(await getDb().execute(sql`
    SELECT count(*)::int AS n FROM kb_sync_jobs WHERE kind = 'url_site' AND status = 'running'
  `))
  return Math.max(1, row?.n ?? 1)
}

/**
 * One slice of a website import. The job and its site are read again from the
 * database; nothing but the job id is trusted from the caller. A slice runs
 * until its deadline, then the job is queued for the next slice, which carries
 * on from what is stored: pages, batch numbers and charges all live in the
 * database, so a restart or a lost lease repeats no work and no charge.
 */
export async function runSiteSlice(
  jobId: number,
  opts: { sliceMs?: number; pollMs?: number; signal?: AbortSignal } = {},
): Promise<SliceResult> {
  const started = Date.now()
  const deadline = started + (opts.sliceMs ?? SLICE_MS)
  const loopDeadline = deadline - Math.min(CANARY_RESERVE_MS, (opts.sliceMs ?? SLICE_MS) / 4)
  const pollMs = opts.pollMs ?? POLL_MS
  const signal = opts.signal

  const job = await getKbSyncJob(jobId)
  if (!job || job.kind !== 'url_site' || job.status !== 'running') return { done: false, cancelled: false, created: 0, failed: 0 }
  if (job.site_id == null) throw new Error('site job has no site')
  let site = await getSiteForOrg(job.org_id, job.site_id)
  if (!site || site.orgId !== job.org_id) throw new Error('site job points at a site that is not in this workspace')
  // Removing a site needs no import settings.
  if (site.status !== 'deleting' && !readSiteImportBudgets().ok) throw new SiteImportNotConfiguredError()

  const owned = { id: job.id, attempt: job.attempts, org_id: job.org_id }
  const checkLease = async (progress: number, total: number) => {
    if (!(await updateKbSyncJobProgress(owned.id, owned.attempt, progress, total, site!.host))) throw new KbSyncLeaseLostError(owned.id)
  }

  let madeProgress = false
  let waitReason: 'org' | 'platform' | null = null
  let backoffMs: number | null = null
  let modelChanges = 0
  let counts = await countPages(site)

  const finish = async (status: 'succeeded' | 'failed' | 'cancelled', detail: string, created: number): Promise<SliceResult> => {
    await getDb().execute(sql`UPDATE kb_url_sites SET last_synced_at = now(), updated_at = now() WHERE id = ${site!.id} AND org_id = ${site!.orgId}`)
    const recorded = await finishKbSyncJob(owned.id, owned.attempt, { status, detail, syncedCount: created })
    if (!recorded) throw new KbSyncLeaseLostError(owned.id)
    // A delete asked for just as this job ended finds no job to stop; queue one so the site is still removed.
    if ((await getSiteForOrg(site!.orgId, site!.id))?.status === 'deleting') await requestSiteDeletion(site!.orgId, site!.id)
    return { done: true, cancelled: status === 'cancelled', created, failed: counts.failed, detail }
  }

  const cancelOpenBatches = async () => {
    for (const batch of await openBatches(site!)) {
      try {
        if (isCrawl(batch)) {
          await scrapeClient().cancelCrawl(batch.remote_id!.slice(CRAWL_REMOTE_PREFIX.length)).catch(() => false)
          await getDb().execute(sql`UPDATE kb_url_batches SET status = 'abandoned' WHERE site_id = ${site!.id} AND seq = ${batch.seq}`)
        } else {
          // Keeps what the batch already finished, cancels the rest, and sends the unread pages back to waiting.
          await collectBatch(site!, batch.seq)
        }
      } catch (err) {
        logScrapeError(err, { orgId: site!.orgId, siteId: site!.id, seq: batch.seq, stage: 'collect' })
      }
    }
  }

  const stopForFullKb = async () => {
    await cancelOpenBatches()
    await getDb().execute(sql`
      UPDATE kb_url_pages SET status = 'over_cap', markdown = NULL, title = NULL
      WHERE site_id = ${site!.id} AND org_id = ${site!.orgId} AND status IN ('pending', 'scraping', 'scraped')
    `)
    throw new KbSyncUserError(KB_FULL_MESSAGE)
  }

  // The job row goes with the site, so a finished delete has nothing left to record.
  const removeSite = async (): Promise<SliceResult> => {
    await cancelOpenBatches()
    const removal = await deleteSiteInBatches(site!.orgId, site!.id, { deadline: loopDeadline })
    if (removal.done) return { done: true, cancelled: true, created: 0, failed: 0, detail: 'Website deleted' }
    await requeueKbSyncJob(owned.id, owned.attempt, { madeProgress: removal.articlesDeleted > 0 })
    return { done: false, cancelled: true, created: 0, failed: 0 }
  }
  if (site.status === 'deleting') return removeSite()

  while (true) {
    if (signal?.aborted) return { done: false, cancelled: false, created: counts.articles, failed: counts.failed }

    if (await isKbSyncCancelRequested(owned.id)) {
      const current = await getSiteForOrg(site.orgId, site.id)
      if (current?.status === 'deleting') {
        site = current
        return removeSite()
      }
      await cancelOpenBatches()
      await ingestScrapedPages(owned, site, Math.min(deadline, Date.now() + CANCEL_INGEST_MS)).catch((err) => {
        if (err instanceof KbSyncLeaseLostError) throw err
        logger.warn('site import: kept pages were not imported before cancelling', { module: MOD, siteId: site!.id })
      })
      counts = await countPages(site)
      return finish('cancelled', 'Import cancelled', counts.articles)
    }
    if (Date.now() >= loopDeadline) break

    const mappedThisJob = site.lastMappedAt != null && new Date(site.lastMappedAt).getTime() >= new Date(job.created_at).getTime()
    if (!mappedThisJob) {
      const found = await discoverSite(owned, site)
      madeProgress = true
      site = (await getSiteForOrg(job.org_id, job.site_id))!
      if (found.noPagesReason) return finish('failed', NO_PAGES_MESSAGE, 0)
    }

    let activity = false
    let crawlRunning = false
    for (const batch of await openBatches(site)) {
      if (!isCrawl(batch)) continue
      const remoteId = batch.remote_id!.slice(CRAWL_REMOTE_PREFIX.length)
      const tooOld = batch.started_ms != null && Date.now() - batch.started_ms > CRAWL_GIVE_UP_MS
      let status: string | null = null
      try {
        status = (await scrapeClient().getCrawlStatus(remoteId, { autoPaginate: false })).status
      } catch (err) {
        logScrapeError(err, { orgId: site.orgId, siteId: site.id, stage: 'status' })
      }
      if (status === 'scraping' && !tooOld) {
        crawlRunning = true
        continue
      }
      if (status === null && !tooOld) {
        crawlRunning = true
        continue
      }
      if (status === 'scraping') await scrapeClient().cancelCrawl(remoteId).catch(() => false)
      if (status === null) {
        await getDb().execute(sql`UPDATE kb_url_batches SET status = 'abandoned' WHERE site_id = ${site.id} AND seq = ${batch.seq}`)
      } else {
        await collectCrawl(site, remoteId)
      }
      madeProgress = true
      activity = true
    }

    for (const batch of await openBatches(site)) {
      if (isCrawl(batch) || batch.status !== 'running') continue
      const state = await pollBatch(site, batch.seq)
      if (state === 'running') continue
      const result = await collectBatch(site, batch.seq)
      madeProgress = madeProgress || result.scraped + result.failed + result.skipped > 0
      activity = true
    }

    if (!crawlRunning && waitReason === null) {
      const concurrency = concurrencyFor(await activeSiteJobs())
      let inFlight = (await openBatches(site)).filter((b) => !isCrawl(b)).length
      while (inFlight < MAX_BATCHES_IN_FLIGHT) {
        const next = await startNextBatch(owned, site, concurrency)
        if (!next) break
        if ('wait' in next) {
          waitReason = next.wait
          break
        }
        inFlight++
        activity = true
        madeProgress = true
      }
    }

    const ingest = await ingestScrapedPages(owned, site, loopDeadline, { shouldStop: () => isKbSyncCancelRequested(owned.id) })
    if (ingest.ingested + ingest.skipped + ingest.failed > 0) {
      activity = true
      madeProgress = true
    }
    if (ingest.overCap) await stopForFullKb()
    if (ingest.embeddingDown) {
      backoffMs = EMBEDDING_BACKOFF_MINUTES[Math.min(job.idle_slices, EMBEDDING_BACKOFF_MINUTES.length - 1)] * 60_000
      break
    }
    if (ingest.modelChanged && ++modelChanges >= 3) break

    counts = await countPages(site)
    await checkLease(counts.ingested + counts.skipped + counts.failed, Math.max(site.pagesFound, counts.ingested + counts.skipped + counts.failed + counts.waiting + counts.scraping + counts.scraped))

    const inFlightBatches = (await openBatches(site)).length
    const drained = inFlightBatches === 0 && counts.scraped === 0 && !crawlRunning
    if (drained && counts.waiting === 0 && counts.ingested === 0 && counts.skipped === 0 && counts.failed > 0) {
      return finish('failed', NOTHING_IMPORTED_MESSAGE, 0)
    }
    if (drained && counts.waiting === 0) {
      const articles = counts.articles
      let detail = `Imported ${articles} article${articles === 1 ? '' : 's'} from ${counts.ingested} page${counts.ingested === 1 ? '' : 's'}`
      if (counts.failed > 0) detail += `. ${counts.failed} page${counts.failed === 1 ? '' : 's'} could not be imported`
      if (counts.over_cap > 0) detail += `. ${counts.over_cap} page${counts.over_cap === 1 ? ' was' : 's were'} left out because of the page limit`
      if (articles > 0 && !signal?.aborted) {
        const canaryLine = canarySummaryLine(await runCanaries(owned.org_id, { trigger: 'sync', syncJobId: owned.id }))
        if (canaryLine) detail = `${detail}. ${canaryLine}`
      }
      return finish('succeeded', detail, articles)
    }
    if (drained && waitReason !== null) {
      // The day's allowance is used up: carry on at the start of the next UTC day.
      await requeueKbSyncJob(owned.id, owned.attempt, { notBefore: nextUtcDay(), waiting: true, madeProgress, detail: WAITING_MESSAGE })
      return { done: false, cancelled: false, created: counts.articles, failed: counts.failed }
    }

    if (!activity) await sleep(pollMs, signal)
  }

  counts = await countPages(site)
  await requeueKbSyncJob(owned.id, owned.attempt, {
    madeProgress,
    notBefore: backoffMs ? new Date(Date.now() + backoffMs) : undefined,
  })
  return { done: false, cancelled: false, created: counts.articles, failed: counts.failed }
}
