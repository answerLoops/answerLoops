import { randomUUID } from 'node:crypto'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { runMigrations } from '@/lib/db/migrate'
import { claimNextKbSyncJob, enqueueKbSyncJob } from '@/lib/db/queries/kb-sync-jobs'
import { getSiteForOrg } from '@/lib/db/queries/kb-url-sites'
import { createOwnDatabase, type OwnDatabase } from './helpers/pg-own-database'

const h = vi.hoisted(() => ({
  getDb: vi.fn(),
  start: vi.fn(),
  status: vi.fn(),
  errors: vi.fn(),
  cancel: vi.fn(),
  crawlStatus: vi.fn(),
  lookup: vi.fn(),
  embedAvailable: vi.fn(),
}))
vi.mock('@/lib/db/drizzle', () => ({ getDb: h.getDb }))
vi.mock('node:dns/promises', () => ({ lookup: h.lookup }))
vi.mock('@/lib/mock-mode', () => ({ MOCK_EXTERNALS: false }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('@/lib/ai/embed', () => ({ assertEmbeddingAvailable: h.embedAvailable }))
vi.mock('@mendable/firecrawl-js', () => ({ SdkError: class SdkError extends Error {}, Firecrawl: vi.fn() }))
vi.mock('@/lib/ingest/site/scrape-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/ingest/site/scrape-client')>()),
  scrapeClient: () => ({
    startBatchScrape: h.start,
    getBatchScrapeStatus: h.status,
    getBatchScrapeErrors: h.errors,
    cancelBatchScrape: h.cancel,
    getCrawlStatus: h.crawlStatus,
  }),
}))

import { collectBatch, collectCrawl, pollBatch, startNextBatch } from '@/lib/ingest/site/scrape'
import { SCRAPE_OPTIONS } from '@/lib/ingest/site/scrape-client'

const url = process.env.TEST_ACTIVITY_DATABASE_URL
const addr = (n: number | string) => `https://docs.example.com/docs/p${n}`
const doc = (n: number | string, over: Record<string, unknown> = {}, markdown = `A readable page number ${n} with real words in it.`) => ({
  markdown,
  metadata: { sourceURL: addr(n), url: addr(n), statusCode: 200, title: `Page ${n}`, ...over },
})

describe.skipIf(!url)('site page scraping on PostgreSQL', () => {
  let own: OwnDatabase
  let sql: postgres.Sql
  let org: number
  let siteId: number
  let job: { id: number; attempt: number; org_id: number }
  let counter = 0

  const site = async () => (await getSiteForOrg(org, siteId))!
  const seed = async (count: number, status = 'pending') => {
    for (let i = 1; i <= count; i++) {
      await sql`INSERT INTO kb_url_pages (org_id, site_id, url, status) VALUES (${org}, ${siteId}, ${addr(i)}, ${status})`
    }
  }
  const state = async () => (await sql<{ url: string; status: string; markdown: string | null; title: string | null; scrape_attempts: number; last_error: string | null }[]>`
    SELECT url, status, markdown, title, scrape_attempts, last_error FROM kb_url_pages WHERE site_id = ${siteId} ORDER BY id`)
  const used = async () => Number((await sql`SELECT COALESCE(sum(pages), 0)::int AS n FROM kb_scrape_usage WHERE org_id = ${org}`)[0].n)

  async function claim() {
    await sql`DELETE FROM kb_sync_jobs`
    await enqueueKbSyncJob({ orgId: org, kind: 'url_site', siteId })
    const claimed = (await claimNextKbSyncJob('site'))!
    job = { id: claimed.id, attempt: claimed.attempts, org_id: org }
  }

  beforeAll(async () => {
    own = await createOwnDatabase(url!, `kb_scrape_${randomUUID().replaceAll('-', '')}`)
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
    for (const fn of [h.start, h.status, h.errors, h.cancel, h.crawlStatus]) fn.mockReset()
    h.start.mockResolvedValue({ id: 'remote-1' })
    h.errors.mockResolvedValue({ errors: [] })
    h.cancel.mockResolvedValue(true)
    h.lookup.mockResolvedValue([{ address: '93.184.216.34', family: 4 }])
    h.embedAvailable.mockReset().mockResolvedValue(undefined)
    process.env.FIRECRAWL_API_KEY = 'test'
    await sql`DELETE FROM kb_sync_jobs`
    await sql`DELETE FROM kb_url_sites`
    await sql`DELETE FROM kb_scrape_usage`
    await sql`DELETE FROM orgs`
    const [o] = await sql<{ id: number }[]>`INSERT INTO orgs (name) VALUES (${`Scrape ${++counter}`}) RETURNING id`
    org = o.id
    const [s] = await sql<{ id: number }[]>`
      INSERT INTO kb_url_sites (org_id, host, path_prefix, root_url, page_cap)
      VALUES (${org}, 'docs.example.com', '/docs', 'https://docs.example.com/docs', 5000) RETURNING id`
    siteId = s.id
    await claim()
  })

  afterEach(() => {
    delete process.env.KB_SITE_IMPORT_DAILY_PAGES
    delete process.env.KB_SITE_IMPORT_PLATFORM_DAILY_PAGES
    vi.unstubAllGlobals()
  })

  describe('starting a batch', () => {
    it('sends exactly the pinned options, with the pages reserved and charged first', async () => {
      await seed(3)
      let seenWhenSent: { scraping: number; charged: number } | undefined
      h.start.mockImplementation(async () => {
        seenWhenSent = {
          scraping: (await sql`SELECT count(*)::int AS n FROM kb_url_pages WHERE site_id = ${siteId} AND status = 'scraping'`)[0].n,
          charged: await used(),
        }
        return { id: 'remote-1' }
      })
      const started = await startNextBatch(job, await site(), 4)
      expect(started).toEqual({ seq: 1 })
      expect(seenWhenSent).toEqual({ scraping: 3, charged: 3 })
      const [urls, options] = h.start.mock.calls[0]
      expect(urls).toEqual([addr(1), addr(2), addr(3)])
      expect(options).toEqual({
        options: SCRAPE_OPTIONS,
        maxConcurrency: 4,
        ignoreInvalidURLs: true,
        idempotencyKey: expect.stringMatching(/^[0-9a-f-]{36}$/),
      })
      expect(await sql`SELECT remote_id, status FROM kb_url_batches WHERE site_id = ${siteId}`).toEqual([{ remote_id: 'remote-1', status: 'running' }])
    })

    it('leaves concurrency out when it is not set', async () => {
      await seed(1)
      await startNextBatch(job, await site(), undefined)
      expect(h.start.mock.calls[0][1]).not.toHaveProperty('maxConcurrency')
    })

    it('sends only as many pages as are left today', async () => {
      process.env.KB_SITE_IMPORT_DAILY_PAGES = '10'
      await seed(25)
      await startNextBatch(job, await site(), undefined)
      expect(h.start.mock.calls[0][0]).toHaveLength(10)
      expect((await state()).filter((p) => p.status === 'scraping')).toHaveLength(10)
    })

    it('waits and sends nothing when the platform limit is reached', async () => {
      process.env.KB_SITE_IMPORT_PLATFORM_DAILY_PAGES = '5'
      await sql`INSERT INTO kb_scrape_usage (org_id, day, pages) VALUES (0, current_date, 5)`
      await seed(3)
      expect(await startNextBatch(job, await site(), undefined)).toEqual({ wait: 'platform' })
      expect(h.start).not.toHaveBeenCalled()
      expect((await state()).every((p) => p.status === 'pending')).toBe(true)
    })

    it('starts a batch that was reserved but never sent with the same key and no second charge', async () => {
      await seed(3)
      h.start.mockRejectedValueOnce(Object.assign(new Error('network'), {}))
      await expect(startNextBatch(job, await site(), undefined)).rejects.toThrow()
      expect(await used()).toBe(3)
      // Simulate a restart between reserving and sending: batch reserved, pages marked.
      await sql`UPDATE kb_url_batches SET status = 'reserved' WHERE site_id = ${siteId}`
      await sql`UPDATE kb_url_pages SET status = 'scraping', batch_seq = 1`
      h.start.mockResolvedValue({ id: 'remote-2' })
      expect(await startNextBatch(job, await site(), undefined)).toEqual({ seq: 1 })
      expect(await used()).toBe(3)
      expect(h.start.mock.calls[0][1].idempotencyKey).toBe(h.start.mock.calls[1][1].idempotencyKey)
    })

    it('does not start when the workspace has no usable embedding provider', async () => {
      await seed(2)
      h.embedAvailable.mockRejectedValue(new Error('no provider'))
      await expect(startNextBatch(job, await site(), undefined)).rejects.toThrow('no provider')
      expect(h.start).not.toHaveBeenCalled()
      expect(await used()).toBe(0)
    })

    it('stops with the generic message when the root no longer resolves to a public address', async () => {
      await seed(2)
      h.lookup.mockResolvedValue([{ address: '10.0.0.5', family: 4 }])
      await expect(startNextBatch(job, await site(), undefined)).rejects.toThrow()
      expect(h.start).not.toHaveBeenCalled()
    })

    it('marks waiting pages over the cap instead of reading past it', async () => {
      await sql`UPDATE kb_url_sites SET page_cap = 2 WHERE id = ${siteId}`
      await seed(2, 'ingested')
      await sql`INSERT INTO kb_url_pages (org_id, site_id, url) VALUES (${org}, ${siteId}, ${addr(99)})`
      expect(await startNextBatch(job, await site(), undefined)).toBeNull()
      expect((await state()).find((p) => p.url === addr(99))?.status).toBe('over_cap')
    })

    it('does not retry a page that has used its attempts', async () => {
      await seed(2)
      await sql`UPDATE kb_url_pages SET status = 'failed', scrape_attempts = 3 WHERE url = ${addr(1)}`
      await sql`UPDATE kb_url_pages SET status = 'failed', scrape_attempts = 1, lifetime_scrape_attempts = 6 WHERE url = ${addr(2)}`
      expect(await startNextBatch(job, await site(), undefined)).toBeNull()
      expect(h.start).not.toHaveBeenCalled()
    })
  })

  describe('polling a batch', () => {
    beforeEach(async () => {
      await seed(3)
      await startNextBatch(job, await site(), undefined)
    })

    it('reports a batch that is still moving as running, however long it has taken', async () => {
      await sql`UPDATE kb_url_batches SET started_at = now() - interval '12 minutes', last_progress_at = now() - interval '6 minutes', completed = 1`
      h.status.mockResolvedValue({ status: 'scraping', completed: 2, total: 3, data: [], next: null })
      expect(await pollBatch(await site(), 1)).toBe('running')
      expect(await sql`SELECT completed FROM kb_url_batches`).toEqual([{ completed: 2 }])
    })

    it('reports a batch that has not moved for five minutes as stalled', async () => {
      await sql`UPDATE kb_url_batches SET last_progress_at = now() - interval '6 minutes', completed = 2`
      h.status.mockResolvedValue({ status: 'scraping', completed: 2, total: 3, data: [], next: null })
      expect(await pollBatch(await site(), 1)).toBe('stalled')
    })

    it('reports a finished batch as done', async () => {
      h.status.mockResolvedValue({ status: 'completed', completed: 3, total: 3, data: [], next: null })
      expect(await pollBatch(await site(), 1)).toBe('done')
    })
  })

  describe('collecting results', () => {
    beforeEach(async () => {
      await seed(6)
      await startNextBatch(job, await site(), undefined)
    })

    it('reads results one response page at a time, saving each before fetching the next', async () => {
      const order: string[] = []
      h.status.mockImplementation(async (_id: string, pagination: unknown) => {
        order.push(`first:${JSON.stringify(pagination)}`)
        return { status: 'completed', completed: 6, total: 6, data: [doc(1), doc(2)], next: 'https://api.firecrawl.dev/v2/batch/scrape/remote-1?skip=2' }
      })
      const pages: Record<string, { data: unknown[]; next: string | null }> = {
        'https://api.firecrawl.dev/v2/batch/scrape/remote-1?skip=2': { data: [doc(3), doc(4)], next: 'https://api.firecrawl.dev/v2/batch/scrape/remote-1?skip=4' },
        'https://api.firecrawl.dev/v2/batch/scrape/remote-1?skip=4': { data: [doc(5), doc(6)], next: null },
      }
      vi.stubGlobal('fetch', vi.fn(async (target: URL) => {
        const scraped = (await sql`SELECT count(*)::int AS n FROM kb_url_pages WHERE site_id = ${siteId} AND status = 'scraped'`)[0].n
        order.push(`fetch:${scraped}`)
        return new Response(JSON.stringify(pages[target.toString()]), { status: 200 })
      }))
      const counts = await collectBatch(await site(), 1)
      expect(counts).toEqual({ scraped: 6, failed: 0, skipped: 0 })
      expect(order).toEqual(['first:{"autoPaginate":false}', 'fetch:2', 'fetch:4'])
      expect(await sql`SELECT status FROM kb_url_batches`).toEqual([{ status: 'done' }])
    })

    it('records each kind of result by what the user gets', async () => {
      const huge = 'x'.repeat(2_500_000)
      const long = 'word '.repeat(80_000)
      h.status.mockResolvedValue({
        status: 'completed', completed: 6, total: 6, next: null,
        data: [
          doc(1, { statusCode: 404 }),
          doc(2, { url: 'https://other.example.org/docs/p2' }),
          doc(3, { url: addr(9) }),
          doc(4, {}, huge),
          doc(5, { title: `Evil‮${'t'.repeat(500)}` }, long),
          { markdown: 'unrelated', metadata: { sourceURL: 'https://docs.example.com/docs/not-reserved', statusCode: 200 } },
        ],
      })
      await sql`INSERT INTO kb_url_pages (org_id, site_id, url, status) VALUES (${org}, ${siteId}, ${addr(9)}, 'pending')`
      const counts = await collectBatch(await site(), 1)
      expect(counts).toEqual({ scraped: 1, failed: 2, skipped: 2 })
      const rows = await state()
      const by = (n: number) => rows.find((p) => p.url === addr(n))!
      expect(by(1)).toMatchObject({ status: 'failed', markdown: null, title: null })
      expect(by(2)).toMatchObject({ status: 'skipped', markdown: null, last_error: 'This page moved to another address' })
      expect(by(3)).toMatchObject({ status: 'skipped', markdown: null })
      expect(by(4)).toMatchObject({ status: 'failed', markdown: null })
      expect(by(5).status).toBe('scraped')
      expect(by(5).markdown).toHaveLength(300_000)
      expect(by(5).title!.length).toBeLessThanOrEqual(300)
      expect(by(5).title).not.toContain('‮')
      expect(rows.find((p) => p.url.endsWith('not-reserved'))).toBeUndefined()
    })

    it('skips a page of symbols and records pages the scraper reported as errors', async () => {
      h.status.mockResolvedValue({
        status: 'completed', completed: 6, total: 6, next: null,
        data: [doc(1, {}, '+/+/+/==+/+/+/==+/+/+/==+/+/+/==+/+/+/==')],
      })
      h.errors.mockResolvedValue({ errors: [{ id: 'e1', url: addr(2), error: 'provider detail that must not be stored' }] })
      await collectBatch(await site(), 1)
      const rows = await state()
      expect(rows.find((p) => p.url === addr(1))).toMatchObject({ status: 'skipped', markdown: null })
      expect(rows.find((p) => p.url === addr(2))).toMatchObject({ status: 'failed', last_error: 'This page could not be read' })
    })

    it('keeps what a stalled batch finished, cancels it, and sends the rest back to waiting', async () => {
      h.status.mockResolvedValue({ status: 'scraping', completed: 2, total: 6, next: null, data: [doc(1), doc(2)] })
      await collectBatch(await site(), 1)
      expect(h.cancel).toHaveBeenCalledWith('remote-1')
      const rows = await state()
      expect(rows.filter((p) => p.status === 'scraped')).toHaveLength(2)
      expect(rows.filter((p) => p.status === 'pending')).toHaveLength(4)
      expect(rows.filter((p) => p.status === 'pending').every((p) => p.scrape_attempts === 1)).toBe(true)
    })

    it('fails a page that was not returned after three attempts', async () => {
      await sql`UPDATE kb_url_pages SET scrape_attempts = 2 WHERE url = ${addr(6)}`
      h.status.mockResolvedValue({ status: 'completed', completed: 5, total: 6, next: null, data: [doc(1), doc(2), doc(3), doc(4), doc(5)] })
      await collectBatch(await site(), 1)
      expect((await state()).find((p) => p.url === addr(6))).toMatchObject({ status: 'failed', last_error: 'This page could not be read' })
    })

    it('abandons a batch whose results have expired and sends its pages back to waiting', async () => {
      await sql`UPDATE kb_url_batches SET started_at = now() - interval '24 hours'`
      expect(await collectBatch(await site(), 1)).toEqual({ scraped: 0, failed: 0, skipped: 0 })
      expect(h.status).not.toHaveBeenCalled()
      expect(await sql`SELECT status FROM kb_url_batches`).toEqual([{ status: 'abandoned' }])
      expect((await state()).every((p) => p.status === 'pending')).toBe(true)
    })

    it('does not charge again when a collected batch is collected twice', async () => {
      h.status.mockResolvedValue({ status: 'completed', completed: 6, total: 6, next: null, data: [doc(1)] })
      await collectBatch(await site(), 1)
      const charged = await used()
      expect(await collectBatch(await site(), 1)).toEqual({ scraped: 0, failed: 0, skipped: 0 })
      expect(await used()).toBe(charged)
    })
  })

  describe('collecting a crawl', () => {
    it('stores crawled pages as read and never sends them to be scraped again', async () => {
      await sql`INSERT INTO kb_url_batches (site_id, seq, remote_id, status) VALUES (${siteId}, 1, 'crawl:c1', 'running')`
      h.crawlStatus.mockResolvedValue({
        status: 'completed', next: null,
        data: [doc(1), doc(2, { url: 'https://other.example.org/x', sourceURL: 'https://other.example.org/x' }), doc('3.pdf')],
      })
      const counts = await collectCrawl(await site(), 'c1')
      expect(counts).toEqual({ scraped: 1, skipped: 2 })
      expect(await state()).toEqual([expect.objectContaining({ url: addr(1), status: 'scraped' })])
      expect(h.start).not.toHaveBeenCalled()
      expect(await startNextBatch(job, await site(), undefined)).toBeNull()
      expect(await sql`SELECT status FROM kb_url_batches`).toEqual([{ status: 'done' }])
    })
  })
})
