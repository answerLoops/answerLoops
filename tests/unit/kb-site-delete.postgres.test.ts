import { randomUUID } from 'node:crypto'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { runMigrations } from '@/lib/db/migrate'
import { claimNextKbSyncJob, enqueueKbSyncJob } from '@/lib/db/queries/kb-sync-jobs'
import { listWebsiteSources } from '@/lib/db/queries/kb-url-sites'
import { createOwnDatabase, type OwnDatabase } from './helpers/pg-own-database'

const h = vi.hoisted(() => ({
  getDb: vi.fn(),
  discover: vi.fn(),
  start: vi.fn(),
  poll: vi.fn(),
  collect: vi.fn(),
  ingest: vi.fn(),
  canaries: vi.fn(),
  cancelCrawl: vi.fn(),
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
}))
vi.mock('@/lib/ingest/site/ingest', () => ({ ingestScrapedPages: h.ingest }))
vi.mock('@/lib/kb/canary-runner', () => ({ runCanaries: h.canaries }))
vi.mock('@/lib/ingest/site/scrape-client', () => ({ scrapeClient: () => ({ cancelCrawl: h.cancelCrawl }) }))

import { deleteSiteInBatches, requestSiteDeletion } from '@/lib/ingest/site/delete-site'
import { runSiteSlice } from '@/lib/ingest/site/run-slice'

const url = process.env.TEST_ACTIVITY_DATABASE_URL
const idle = { ingested: 0, failed: 0, skipped: 0, overCap: false, embeddingDown: false, modelChanged: false }
const later = () => Date.now() + 120_000
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

describe.skipIf(!url)('deleting a website in the background on PostgreSQL', () => {
  let own: OwnDatabase
  let sql: postgres.Sql
  let holder: postgres.Sql
  let transactions: ReturnType<typeof vi.fn>
  let org: number
  let otherOrg: number
  let siteId: number
  let counter = 0

  const addr = (n: number | string) => `https://docs.example.com/docs/p${n}`
  async function source(owner: number, filename: string, articles: number) {
    const [row] = await sql<{ id: number }[]>`
      INSERT INTO kb_sources (org_id, filename, file_type, size_bytes, chunk_count)
      VALUES (${owner}, ${filename}, 'url', 10, ${articles}) RETURNING id`
    await sql`
      INSERT INTO kb_articles (org_id, question, answer, embedding, model, source_id)
      SELECT ${owner}, 'q' || g, 'a' || g, '[]', 'model-a', ${row.id} FROM generate_series(1, ${articles}::int) g`
    return row.id
  }
  const linkPage = async (n: number | string, sourceId: number | null, owner = org, site = siteId) => {
    await sql`INSERT INTO kb_url_pages (org_id, site_id, url, status, source_id) VALUES (${owner}, ${site}, ${addr(n)}, 'ingested', ${sourceId})`
  }
  const totals = async () => ({
    articles: (await sql`SELECT count(*)::int AS n FROM kb_articles WHERE org_id = ${org}`)[0].n as number,
    sources: (await sql`SELECT count(*)::int AS n FROM kb_sources WHERE org_id = ${org}`)[0].n as number,
    pages: (await sql`SELECT count(*)::int AS n FROM kb_url_pages WHERE org_id = ${org}`)[0].n as number,
    sites: (await sql`SELECT count(*)::int AS n FROM kb_url_sites WHERE org_id = ${org}`)[0].n as number,
  })
  const jobs = () => sql`SELECT * FROM kb_sync_jobs WHERE site_id = ${siteId} ORDER BY id`

  beforeAll(async () => {
    own = await createOwnDatabase(url!, `kb_delete_${randomUUID().replaceAll('-', '')}`)
    sql = postgres(own.url, { max: 1, prepare: false, onnotice: () => {}, connection: { lock_timeout: 10_000, statement_timeout: 60_000 } })
    holder = postgres(own.url, { max: 1, prepare: false, onnotice: () => {} })
    h.getDb.mockReturnValue(drizzle(sql))
    await runMigrations()
  }, 120_000)

  afterAll(async () => {
    try {
      await holder?.end({ timeout: 5 })
      await sql?.end({ timeout: 5 })
    } finally {
      await own?.drop()
    }
  })

  beforeEach(async () => {
    const db = drizzle(sql)
    transactions = vi.fn(db.transaction.bind(db))
    db.transaction = transactions as typeof db.transaction
    h.getDb.mockReset().mockReturnValue(db)
    h.discover.mockReset().mockResolvedValue({ total: 0, added: 0 })
    h.start.mockReset().mockResolvedValue(null)
    h.poll.mockReset().mockResolvedValue('running')
    h.collect.mockReset().mockResolvedValue({ scraped: 0, failed: 0, skipped: 0 })
    h.ingest.mockReset().mockResolvedValue({ ...idle })
    h.canaries.mockReset().mockResolvedValue(null)
    h.cancelCrawl.mockReset().mockResolvedValue(true)
    await sql`DELETE FROM kb_sync_jobs`
    await sql`DELETE FROM kb_url_sites`
    await sql`DELETE FROM kb_articles`
    await sql`DELETE FROM kb_sources`
    await sql`DELETE FROM kb_scrape_usage`
    await sql`DELETE FROM kb_site_import_log`
    await sql`DELETE FROM orgs`
    const [a] = await sql<{ id: number }[]>`INSERT INTO orgs (name) VALUES (${`Delete ${++counter}`}) RETURNING id`
    const [b] = await sql<{ id: number }[]>`INSERT INTO orgs (name) VALUES (${`Delete other ${counter}`}) RETURNING id`
    org = a.id
    otherOrg = b.id
    const [s] = await sql<{ id: number }[]>`
      INSERT INTO kb_url_sites (org_id, host, path_prefix, root_url, page_cap)
      VALUES (${org}, 'docs.example.com', '/docs', 'https://docs.example.com/docs', 5000) RETURNING id`
    siteId = s.id
  })

  describe('asking for a site to be deleted', () => {
    it('hides the site at once and queues a job that can run on the hidden site', async () => {
      expect(await listWebsiteSources(org)).toHaveLength(1)
      expect(await requestSiteDeletion(org, siteId)).toBe('deleting')
      expect(await listWebsiteSources(org)).toHaveLength(0)
      const claimed = await claimNextKbSyncJob('site')
      expect(claimed).toMatchObject({ kind: 'url_site', site_id: siteId, org_id: org, cancel_requested: true })
    })

    it('asks a job that is already running to stop instead of adding a second job', async () => {
      await enqueueKbSyncJob({ orgId: org, kind: 'url_site', siteId })
      const running = (await claimNextKbSyncJob('site'))!
      expect(await requestSiteDeletion(org, siteId)).toBe('deleting')
      const rows = await jobs()
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({ id: running.id, status: 'running', cancel_requested: true })
    })

    it('lets a waiting job run now so the delete is not held until tomorrow', async () => {
      await enqueueKbSyncJob({ orgId: org, kind: 'url_site', siteId })
      await sql`UPDATE kb_sync_jobs SET not_before = now() + interval '9 hours' WHERE site_id = ${siteId}`
      await requestSiteDeletion(org, siteId)
      expect(await claimNextKbSyncJob('site')).toMatchObject({ site_id: siteId, cancel_requested: true })
    })

    it('does the same for a site that is already being deleted, without a second job', async () => {
      await requestSiteDeletion(org, siteId)
      expect(await requestSiteDeletion(org, siteId)).toBe('deleting')
      expect(await jobs()).toHaveLength(1)
    })

    it('does not find a site in another workspace or one that does not exist', async () => {
      expect(await requestSiteDeletion(otherOrg, siteId)).toBe('not_found')
      expect(await requestSiteDeletion(org, siteId + 1000)).toBe('not_found')
      expect((await sql`SELECT status FROM kb_url_sites WHERE id = ${siteId}`)[0].status).toBe('active')
      expect(await jobs()).toHaveLength(0)
    })

    it('waits for a short lock on the job and still answers', async () => {
      await enqueueKbSyncJob({ orgId: org, kind: 'url_site', siteId })
      const held = holder.begin(async (tx) => {
        await tx`SELECT id FROM kb_sync_jobs WHERE site_id = ${siteId} FOR UPDATE`
        await sleep(400)
      })
      await sleep(100)
      const started = Date.now()
      expect(await requestSiteDeletion(org, siteId, { lockTimeoutMs: 3_000 })).toBe('deleting')
      expect(Date.now() - started).toBeLessThan(3_000)
      await held
      expect((await sql`SELECT status FROM kb_url_sites WHERE id = ${siteId}`)[0].status).toBe('deleting')
    })

    it('gives up with "busy" when the lock lasts too long and leaves the site as it was', async () => {
      await enqueueKbSyncJob({ orgId: org, kind: 'url_site', siteId })
      const held = holder.begin(async (tx) => {
        await tx`SELECT id FROM kb_sync_jobs WHERE site_id = ${siteId} FOR UPDATE`
        await sleep(1_500)
      })
      await sleep(100)
      expect(await requestSiteDeletion(org, siteId, { lockTimeoutMs: 300 })).toBe('busy')
      await held
      expect((await sql`SELECT status FROM kb_url_sites WHERE id = ${siteId}`)[0].status).toBe('active')
      expect((await jobs())[0]).toMatchObject({ cancel_requested: false })
    })
  })

  describe('removing the site in batches', () => {
    it('removes 5,000 articles in at least five transactions and leaves nothing of the site behind', async () => {
      const first = await source(org, addr('a'), 3_000)
      const second = await source(org, addr('b'), 2_000)
      await linkPage('a', first)
      await linkPage('b', second)
      await linkPage('c', null)
      await requestSiteDeletion(org, siteId)
      transactions.mockClear()

      const result = await deleteSiteInBatches(org, siteId, { deadline: later() })

      expect(result.done).toBe(true)
      expect(transactions.mock.calls.length).toBeGreaterThanOrEqual(5)
      expect(await totals()).toEqual({ articles: 0, sources: 0, pages: 0, sites: 0 })
      expect(await jobs()).toHaveLength(0)
    })

    it('removes a single-page source the site adopted, even when its address is outside the site', async () => {
      const adopted = await source(org, 'https://other.example.net/solo', 3)
      await linkPage('solo', adopted)
      await requestSiteDeletion(org, siteId)
      await deleteSiteInBatches(org, siteId, { deadline: later() })
      expect(await totals()).toEqual({ articles: 0, sources: 0, pages: 0, sites: 0 })
    })

    it('keeps sources and articles that only share the site address prefix, and other workspaces', async () => {
      const mine = await source(org, addr('mine'), 4)
      await linkPage('mine', mine)
      await source(org, 'https://docs.example.com/docs/not-linked', 5)
      await source(otherOrg, addr('mine'), 6)
      await requestSiteDeletion(org, siteId)
      await deleteSiteInBatches(org, siteId, { deadline: later() })
      expect(await totals()).toEqual({ articles: 5, sources: 1, pages: 0, sites: 0 })
      expect((await sql`SELECT count(*)::int AS n FROM kb_articles WHERE org_id = ${otherOrg}`)[0].n).toBe(6)
    })

    it('keeps the usage ledger and the import log', async () => {
      await sql`INSERT INTO kb_scrape_usage (org_id, day, pages) VALUES (${org}, current_date, 12)`
      await sql`INSERT INTO kb_site_import_log (org_id, site_key, kind) VALUES (${org}, 'docs.example.com/docs', 'import')`
      await requestSiteDeletion(org, siteId)
      await deleteSiteInBatches(org, siteId, { deadline: later() })
      expect((await sql`SELECT count(*)::int AS n FROM kb_scrape_usage WHERE org_id = ${org}`)[0].n).toBe(1)
      expect((await sql`SELECT count(*)::int AS n FROM kb_site_import_log WHERE org_id = ${org}`)[0].n).toBe(1)
    })

    it('stops at its deadline, reports that it is not done, and finishes on the next call', async () => {
      const src = await source(org, addr('a'), 450)
      await linkPage('a', src)
      await requestSiteDeletion(org, siteId)

      const early = await deleteSiteInBatches(org, siteId, { deadline: Date.now() - 1, batchSize: 100 })
      expect(early.done).toBe(false)
      expect((await totals()).articles).toBe(450)

      const rest = await deleteSiteInBatches(org, siteId, { deadline: later(), batchSize: 100 })
      expect(rest.done).toBe(true)
      expect(await totals()).toEqual({ articles: 0, sources: 0, pages: 0, sites: 0 })
    })

    it('does nothing to a site that is still active', async () => {
      const src = await source(org, addr('a'), 3)
      await linkPage('a', src)
      const result = await deleteSiteInBatches(org, siteId, { deadline: later() })
      expect(result.done).toBe(false)
      expect(await totals()).toEqual({ articles: 3, sources: 1, pages: 1, sites: 1 })
    })
  })

  describe('the background job', () => {
    const claim = async () => (await claimNextKbSyncJob('site'))!

    it('deletes the site when its job runs, without needing the import settings', async () => {
      const src = await source(org, addr('a'), 25)
      await linkPage('a', src)
      await requestSiteDeletion(org, siteId)
      const job = await claim()
      const result = await runSiteSlice(job.id, { sliceMs: 5_000, pollMs: 20 })
      expect(result.done).toBe(true)
      expect(await totals()).toEqual({ articles: 0, sources: 0, pages: 0, sites: 0 })
      expect(h.discover).not.toHaveBeenCalled()
      expect(h.start).not.toHaveBeenCalled()
    })

    it('stops a running import first when the site is deleted partway through', async () => {
      const src = await source(org, addr('a'), 10)
      await linkPage('a', src)
      await sql`INSERT INTO kb_url_pages (org_id, site_id, url, status) VALUES (${org}, ${siteId}, ${addr('wait')}, 'pending')`
      await enqueueKbSyncJob({ orgId: org, kind: 'url_site', siteId })
      const job = await claim()
      h.discover.mockImplementation(async () => {
        await requestSiteDeletion(org, siteId)
        return { total: 2, added: 0 }
      })
      const result = await runSiteSlice(job.id, { sliceMs: 5_000, pollMs: 20 })
      expect(result.done).toBe(true)
      expect(await totals()).toEqual({ articles: 0, sources: 0, pages: 0, sites: 0 })
    })

    it('queues the delete again when the import finishes just as the site is deleted', async () => {
      await enqueueKbSyncJob({ orgId: org, kind: 'url_site', siteId })
      const job = await claim()
      h.discover.mockImplementation(async () => {
        await sql`UPDATE kb_url_sites SET status = 'deleting' WHERE id = ${siteId}`
        return { total: 0, added: 0 }
      })
      await runSiteSlice(job.id, { sliceMs: 5_000, pollMs: 20 })
      const queued = (await jobs()).filter((row) => row.status === 'queued')
      expect(queued).toHaveLength(1)
      expect(queued[0]).toMatchObject({ cancel_requested: true })
    })

    it('puts the job back in the queue when time runs out before the delete is finished', async () => {
      const src = await source(org, addr('a'), 3_500)
      await linkPage('a', src)
      await requestSiteDeletion(org, siteId)
      const job = await claim()
      const result = await runSiteSlice(job.id, { sliceMs: 0, pollMs: 20 })
      expect(result.done).toBe(false)
      expect((await totals()).articles).toBe(3_500)
      expect((await sql`SELECT status, cancel_requested FROM kb_sync_jobs WHERE id = ${job.id}`)[0]).toMatchObject({ status: 'queued', cancel_requested: true })
      const next = await claim()
      expect((await runSiteSlice(next.id, { sliceMs: 60_000, pollMs: 20 })).done).toBe(true)
      expect(await totals()).toEqual({ articles: 0, sources: 0, pages: 0, sites: 0 })
    })
  })
})
