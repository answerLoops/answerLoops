import { randomUUID } from 'node:crypto'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { runMigrations } from '@/lib/db/migrate'
import { claimNextKbSyncJob, enqueueKbSyncJob } from '@/lib/db/queries/kb-sync-jobs'
import { createOwnDatabase, type OwnDatabase } from './helpers/pg-own-database'

const h = vi.hoisted(() => ({
  getDb: vi.fn(),
  discover: vi.fn(),
  start: vi.fn(),
  poll: vi.fn(),
  collect: vi.fn(),
  collectCrawl: vi.fn(),
  ingest: vi.fn(),
  canaries: vi.fn(),
  cancelCrawl: vi.fn(),
  crawlStatus: vi.fn(),
}))
vi.mock('@/lib/db/drizzle', () => ({ getDb: h.getDb }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('@/lib/ingest/site/discover', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/ingest/site/discover')>()),
  discoverSite: h.discover,
}))
vi.mock('@/lib/ingest/site/scrape', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/ingest/site/scrape')>()),
  startNextBatch: h.start,
  pollBatch: h.poll,
  collectBatch: h.collect,
  collectCrawl: h.collectCrawl,
}))
vi.mock('@/lib/ingest/site/ingest', () => ({ ingestScrapedPages: h.ingest }))
vi.mock('@/lib/kb/canary-runner', () => ({ runCanaries: h.canaries }))
vi.mock('@/lib/ingest/site/scrape-client', () => ({
  scrapeClient: () => ({ cancelCrawl: h.cancelCrawl, getCrawlStatus: h.crawlStatus }),
}))

import { KB_FULL_MESSAGE, NO_PAGES_MESSAGE, CANCEL_INGEST_MS, NOTHING_IMPORTED_MESSAGE, runSiteSlice, WAITING_MESSAGE } from '@/lib/ingest/site/run-slice'
import { KbSyncLeaseLostError, KbSyncUserError } from '@/lib/kb-sync/errors'
import { SiteImportNotConfiguredError } from '@/lib/kb/site-limits'

const url = process.env.TEST_ACTIVITY_DATABASE_URL
const idle = { ingested: 0, failed: 0, skipped: 0, overCap: false, embeddingDown: false, modelChanged: false }
const fast = { sliceMs: 600, pollMs: 20 }

describe.skipIf(!url)('running a site import slice on PostgreSQL', () => {
  let own: OwnDatabase
  let sql: postgres.Sql
  let org: number
  let siteId: number
  let jobId: number
  let counter = 0

  const addr = (n: number) => `https://docs.example.com/docs/p${n}`
  const seedPages = async (count: number, status: string, chunks = 0) => {
    for (let i = 1; i <= count; i++) {
      await sql`INSERT INTO kb_url_pages (org_id, site_id, url, status, chunk_count) VALUES (${org}, ${siteId}, ${addr(i)}, ${status}, ${chunks})`
    }
  }
  const job = async () => (await sql`SELECT * FROM kb_sync_jobs WHERE id = ${jobId}`)[0]
  const mapped = () => sql`UPDATE kb_url_sites SET last_mapped_at = now() + interval '1 minute', pages_found = 10 WHERE id = ${siteId}`
  const openBatch = (seq: number, status = 'running', remote: string | null = `remote-${seq}`) =>
    sql`INSERT INTO kb_url_batches (site_id, seq, remote_id, status, started_at) VALUES (${siteId}, ${seq}, ${remote}, ${status}, now())`

  async function newJob() {
    await sql`DELETE FROM kb_sync_jobs`
    await enqueueKbSyncJob({ orgId: org, kind: 'url_site', siteId })
    const claimed = (await claimNextKbSyncJob('site'))!
    jobId = claimed.id
  }

  beforeAll(async () => {
    own = await createOwnDatabase(url!, `kb_slice_${randomUUID().replaceAll('-', '')}`)
    sql = postgres(own.url, { max: 1, prepare: false, onnotice: () => {}, connection: { lock_timeout: 10_000, statement_timeout: 30_000 } })
    h.getDb.mockReturnValue(drizzle(sql))
    await runMigrations()
  }, 120_000)

  afterAll(async () => {
    try {
      await sql?.end({ timeout: 5 })
    } finally {
      await own?.drop()
    }
  })

  beforeEach(async () => {
    h.getDb.mockReset().mockReturnValue(drizzle(sql))
    h.discover.mockReset().mockResolvedValue({ total: 10, added: 10 })
    h.start.mockReset().mockResolvedValue(null)
    h.poll.mockReset().mockResolvedValue('running')
    h.collect.mockReset().mockResolvedValue({ scraped: 0, failed: 0, skipped: 0 })
    h.collectCrawl.mockReset().mockResolvedValue({ scraped: 0, skipped: 0 })
    h.ingest.mockReset().mockResolvedValue({ ...idle })
    h.canaries.mockReset().mockResolvedValue(null)
    h.cancelCrawl.mockReset().mockResolvedValue(true)
    h.crawlStatus.mockReset().mockResolvedValue({ status: 'scraping' })
    await sql`DELETE FROM kb_sync_jobs`
    await sql`DELETE FROM kb_url_sites`
    await sql`DELETE FROM orgs`
    const [o] = await sql<{ id: number }[]>`INSERT INTO orgs (name) VALUES (${`Slice ${++counter}`}) RETURNING id`
    org = o.id
    const [s] = await sql<{ id: number }[]>`
      INSERT INTO kb_url_sites (org_id, host, path_prefix, root_url, page_cap)
      VALUES (${org}, 'docs.example.com', '/docs', 'https://docs.example.com/docs', 5000) RETURNING id`
    siteId = s.id
    await newJob()
  })

  afterEach(() => {
    delete process.env.DEPLOYMENT_MODE
  })

  it('discovers pages first when the site was not mapped for this job', async () => {
    h.discover.mockImplementation(async () => {
      await mapped()
      return { total: 10, added: 10 }
    })
    await seedPages(2, 'ingested', 3)
    const result = await runSiteSlice(jobId, fast)
    expect(h.discover).toHaveBeenCalledTimes(1)
    expect(result.done).toBe(true)
  })

  it('finishes with the redirect message when the address leads nowhere in scope', async () => {
    h.discover.mockResolvedValue({ total: 0, added: 0, noPagesReason: 'none_in_scope' })
    const result = await runSiteSlice(jobId, fast)
    expect(result).toMatchObject({ done: true })
    expect(await job()).toMatchObject({ status: 'failed', detail: NO_PAGES_MESSAGE })
    expect(h.start).not.toHaveBeenCalled()
  })

  it('finishes once every page is handled and runs the canaries once', async () => {
    await mapped()
    await seedPages(4, 'ingested', 3)
    await sql`UPDATE kb_url_pages SET status = 'failed', scrape_attempts = 3 WHERE url = ${addr(4)}`
    const result = await runSiteSlice(jobId, fast)
    expect(result).toMatchObject({ done: true, cancelled: false, created: 9 })
    expect(await job()).toMatchObject({ status: 'succeeded', synced_count: 9 })
    expect((await job()).detail).toContain('Imported 9 articles from 3 pages')
    expect((await job()).detail).toContain('1 page could not be imported')
    expect(h.canaries).toHaveBeenCalledTimes(1)
  })

  it('fails the job when every page failed and nothing was imported', async () => {
    await mapped()
    await seedPages(2, 'failed')
    await sql`UPDATE kb_url_pages SET scrape_attempts = 3`
    const result = await runSiteSlice(jobId, fast)
    expect(result).toMatchObject({ done: true, cancelled: false, created: 0 })
    expect(await job()).toMatchObject({ status: 'failed', detail: NOTHING_IMPORTED_MESSAGE })
    expect(h.canaries).not.toHaveBeenCalled()
  })

  it('keeps the job succeeded when some pages failed but others were imported', async () => {
    await mapped()
    await seedPages(1, 'ingested', 3)
    await sql`INSERT INTO kb_url_pages (org_id, site_id, url, status, scrape_attempts) VALUES (${org}, ${siteId}, ${addr(9)}, 'failed', 3)`
    await runSiteSlice(jobId, fast)
    expect(await job()).toMatchObject({ status: 'succeeded' })
  })

  it('queues the job again when the slice runs out of time with work left', async () => {
    await mapped()
    await seedPages(5, 'pending')
    const before = Date.now()
    const result = await runSiteSlice(jobId, fast)
    expect(result.done).toBe(false)
    const row = await job()
    expect(row.status).toBe('queued')
    expect(new Date(row.not_before).getTime()).toBeLessThanOrEqual(Date.now() + 1_000)
    expect(Date.now() - before).toBeLessThan(3_000)
    expect(h.canaries).not.toHaveBeenCalled()
  })

  it('waits for the next UTC day when the allowance is used up, without counting an idle slice', async () => {
    await mapped()
    await seedPages(5, 'pending')
    h.start.mockResolvedValue({ wait: 'platform' })
    await runSiteSlice(jobId, fast)
    const row = await job()
    expect(row.status).toBe('queued')
    expect(row.idle_slices).toBe(0)
    const tomorrow = new Date()
    tomorrow.setUTCHours(24, 0, 0, 0)
    expect(new Date(row.not_before).getTime()).toBe(tomorrow.getTime())
    expect(row.detail).toBe(WAITING_MESSAGE)
  })

  it('clears the waiting message when the job is picked up again', async () => {
    await mapped()
    await seedPages(5, 'pending')
    h.start.mockResolvedValue({ wait: 'platform' })
    await runSiteSlice(jobId, fast)
    expect((await job()).detail).toBe(WAITING_MESSAGE)
    await sql`UPDATE kb_sync_jobs SET not_before = now() WHERE id = ${jobId}`
    const claimed = await claimNextKbSyncJob('site')
    expect(claimed?.id).toBe(jobId)
    expect((await job()).detail).toBeNull()
  })

  it('imports pages while a batch is still being scraped', async () => {
    await mapped()
    await seedPages(2, 'scraped')
    await openBatch(1)
    let runningWhenIngesting = 0
    h.ingest.mockImplementationOnce(async () => {
      runningWhenIngesting = (await sql`SELECT count(*)::int AS n FROM kb_url_batches WHERE status = 'running'`)[0].n
      return { ...idle }
    })
    await runSiteSlice(jobId, fast)
    expect(runningWhenIngesting).toBe(1)
    expect(h.poll).toHaveBeenCalled()
  })

  it('collects a batch that has finished and goes on to import its pages', async () => {
    await mapped()
    await seedPages(2, 'scraping')
    await openBatch(1)
    h.poll.mockResolvedValue('done')
    h.collect.mockImplementation(async () => {
      await sql`UPDATE kb_url_batches SET status = 'done'`
      await sql`UPDATE kb_url_pages SET status = 'ingested', chunk_count = 2`
      return { scraped: 2, failed: 0, skipped: 0 }
    })
    const result = await runSiteSlice(jobId, fast)
    expect(h.collect).toHaveBeenCalledWith(expect.objectContaining({ id: siteId }), 1)
    expect(result).toMatchObject({ done: true, created: 4 })
  })

  it('cancels a running batch, keeps what it finished and ends cancelled', async () => {
    await mapped()
    await seedPages(3, 'scraping')
    await openBatch(1)
    await sql`UPDATE kb_sync_jobs SET cancel_requested = true WHERE id = ${jobId}`
    const result = await runSiteSlice(jobId, fast)
    expect(result.cancelled).toBe(true)
    expect(h.collect).toHaveBeenCalledWith(expect.objectContaining({ id: siteId }), 1)
    expect(h.ingest).toHaveBeenCalled()
    expect(await job()).toMatchObject({ status: 'cancelled', detail: 'Import cancelled' })
  })

  it('gives the import of kept pages only a short time once cancelled', async () => {
    await mapped()
    await seedPages(3, 'scraped')
    await sql`UPDATE kb_sync_jobs SET cancel_requested = true WHERE id = ${jobId}`
    await runSiteSlice(jobId, { sliceMs: 10 * 60_000, pollMs: 20 })
    const deadline = h.ingest.mock.calls[0][2] as number
    expect(deadline - Date.now()).toBeLessThanOrEqual(CANCEL_INGEST_MS)
  })

  it('lets the page import notice a cancel between rounds', async () => {
    await mapped()
    await seedPages(3, 'scraped')
    let stop: (() => Promise<boolean>) | undefined
    h.ingest.mockImplementationOnce(async (_job: unknown, _site: unknown, _deadline: number, opts?: { shouldStop?: () => Promise<boolean> }) => {
      stop = opts?.shouldStop
      return { ...idle }
    })
    await runSiteSlice(jobId, fast)
    expect(await stop?.()).toBe(false)
    await sql`UPDATE kb_sync_jobs SET cancel_requested = true WHERE id = ${jobId}`
    expect(await stop?.()).toBe(true)
  })

  it('cancels a crawl that is still running', async () => {
    await mapped()
    await openBatch(1, 'running', 'crawl:c1')
    await sql`UPDATE kb_sync_jobs SET cancel_requested = true WHERE id = ${jobId}`
    await runSiteSlice(jobId, fast)
    expect(h.cancelCrawl).toHaveBeenCalledWith('c1')
    expect((await sql`SELECT status FROM kb_url_batches`)[0].status).toBe('abandoned')
  })

  it('waits for a crawl that is still running and collects it when it completes', async () => {
    await mapped()
    await openBatch(1, 'running', 'crawl:c1')
    h.crawlStatus.mockResolvedValueOnce({ status: 'scraping' }).mockResolvedValue({ status: 'completed' })
    h.collectCrawl.mockImplementation(async () => {
      await sql`UPDATE kb_url_batches SET status = 'done'`
      return { scraped: 0, skipped: 0 }
    })
    const result = await runSiteSlice(jobId, fast)
    expect(h.collectCrawl).toHaveBeenCalledWith(expect.objectContaining({ id: siteId }), 'c1')
    expect(h.crawlStatus.mock.calls.length).toBeGreaterThanOrEqual(2)
    expect(result.done).toBe(true)
  })

  it('does not resume a reserved batch that holds no pages', async () => {
    await mapped()
    await openBatch(1, 'reserved', null)
    await runSiteSlice(jobId, fast)
    expect((await sql`SELECT status FROM kb_url_batches`)[0].status).toBe('abandoned')
  })

  it('cannot be given a site from another workspace', async () => {
    const [other] = await sql<{ id: number }[]>`INSERT INTO orgs (name) VALUES ('Other workspace') RETURNING id`
    const [foreign] = await sql<{ id: number }[]>`
      INSERT INTO kb_url_sites (org_id, host, path_prefix, root_url, page_cap)
      VALUES (${other.id}, 'docs.example.com', '/docs', 'https://docs.example.com/docs', 5000) RETURNING id`
    await expect(sql`UPDATE kb_sync_jobs SET site_id = ${foreign.id} WHERE id = ${jobId}`).rejects.toThrow(/foreign key/)
    expect(h.start).not.toHaveBeenCalled()
  })

  it('refuses to run in a cloud deployment with a budget setting missing', async () => {
    process.env.DEPLOYMENT_MODE = 'cloud'
    await expect(runSiteSlice(jobId, fast)).rejects.toBeInstanceOf(SiteImportNotConfiguredError)
    expect(h.discover).not.toHaveBeenCalled()
    expect(h.start).not.toHaveBeenCalled()
  })

  it('stops quietly for the caller to handle when the lease is lost', async () => {
    await mapped()
    await seedPages(2, 'scraped')
    h.ingest.mockRejectedValue(new KbSyncLeaseLostError(jobId))
    await expect(runSiteSlice(jobId, fast)).rejects.toBeInstanceOf(KbSyncLeaseLostError)
    expect((await job()).status).toBe('running')
  })

  it('backs off when the embedding provider keeps failing', async () => {
    await mapped()
    await seedPages(2, 'scraped')
    h.ingest.mockResolvedValue({ ...idle, embeddingDown: true })
    await runSiteSlice(jobId, fast)
    const row = await job()
    expect(row.status).toBe('queued')
    const waitedMs = new Date(row.not_before).getTime() - Date.now()
    expect(waitedMs).toBeGreaterThan(50_000)
    expect(waitedMs).toBeLessThanOrEqual(60_000)
  })

  it('ends with the knowledge-base-full message and leaves waiting pages over the cap', async () => {
    await mapped()
    await seedPages(3, 'pending')
    h.ingest.mockResolvedValue({ ...idle, overCap: true })
    await expect(runSiteSlice(jobId, fast)).rejects.toThrow(new KbSyncUserError(KB_FULL_MESSAGE))
    expect((await sql`SELECT DISTINCT status FROM kb_url_pages`).map((p) => p.status)).toEqual(['over_cap'])
  })

  it('does nothing for a job that is not running', async () => {
    await sql`UPDATE kb_sync_jobs SET status = 'queued' WHERE id = ${jobId}`
    expect(await runSiteSlice(jobId, fast)).toMatchObject({ done: false })
    expect(h.discover).not.toHaveBeenCalled()
  })
})
