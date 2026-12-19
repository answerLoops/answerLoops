import { randomUUID } from 'node:crypto'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { runMigrations } from '@/lib/db/migrate'
import { claimNextKbSyncJob, enqueueKbSyncJob } from '@/lib/db/queries/kb-sync-jobs'
import { createOwnDatabase, type OwnDatabase } from './helpers/pg-own-database'

const h = vi.hoisted(() => ({ getDb: vi.fn(), map: vi.fn(), startCrawl: vi.fn(), lookup: vi.fn() }))
vi.mock('@/lib/db/drizzle', () => ({ getDb: h.getDb }))
vi.mock('node:dns/promises', () => ({ lookup: h.lookup }))
vi.mock('@/lib/mock-mode', () => ({ MOCK_EXTERNALS: false }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('@mendable/firecrawl-js', () => ({ SdkError: class SdkError extends Error {}, Firecrawl: vi.fn() }))
vi.mock('@/lib/ingest/site/scrape-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/ingest/site/scrape-client')>()),
  scrapeClient: () => ({ map: h.map, startCrawl: h.startCrawl }),
}))

import { discoverSite, MAP_LIMIT } from '@/lib/ingest/site/discover'
import { CRAWL_OPTIONS_BASE } from '@/lib/ingest/site/scrape-client'

const url = process.env.TEST_ACTIVITY_DATABASE_URL
const links = (paths: string[], host = 'docs.example.com') => ({ links: paths.map((p) => ({ url: `https://${host}${p}` })) })

describe.skipIf(!url)('site discovery on PostgreSQL', () => {
  let own: OwnDatabase
  let sql: postgres.Sql
  let org: number
  let siteId: number
  let counter = 0

  const loadSite = async () => {
    const { getSiteForOrg } = await import('@/lib/db/queries/kb-url-sites')
    return (await getSiteForOrg(org, siteId))!
  }
  const run = async (site?: Awaited<ReturnType<typeof loadSite>>) => {
    await sql`DELETE FROM kb_sync_jobs`
    await enqueueKbSyncJob({ orgId: org, kind: 'url_site', siteId })
    const job = (await claimNextKbSyncJob('site'))!
    return discoverSite({ id: job.id, attempt: job.attempts }, site ?? (await loadSite()))
  }
  const pages = async () => (await sql<{ url: string; status: string }[]>`SELECT url, status FROM kb_url_pages WHERE site_id = ${siteId} ORDER BY url`)
  const newSite = async (prefix = '/docs', cap = 5000) => {
    const [row] = await sql<{ id: number }[]>`
      INSERT INTO kb_url_sites (org_id, host, path_prefix, root_url, page_cap)
      VALUES (${org}, 'docs.example.com', ${prefix}, ${`https://docs.example.com${prefix}`}, ${cap}) RETURNING id`
    siteId = row.id
  }

  beforeAll(async () => {
    own = await createOwnDatabase(url!, `kb_discover_${randomUUID().replaceAll('-', '')}`)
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
    h.map.mockReset()
    h.startCrawl.mockReset()
    h.lookup.mockResolvedValue([{ address: '93.184.216.34', family: 4 }])
    process.env.FIRECRAWL_API_KEY = 'test'
    await sql`DELETE FROM kb_sync_jobs`
    await sql`DELETE FROM kb_url_sites`
    await sql`DELETE FROM kb_sources`
    await sql`DELETE FROM kb_scrape_usage`
    await sql`DELETE FROM orgs`
    const [row] = await sql<{ id: number }[]>`INSERT INTO orgs (name) VALUES (${`Discovery ${++counter}`}) RETURNING id`
    org = row.id
    await newSite()
  })

  afterEach(() => {
    delete process.env.KB_SITE_IMPORT_DAILY_PAGES
  })

  it('records the pages found under the address and sets the site totals', async () => {
    h.map.mockResolvedValue(links(['/docs/a', '/docs/b', '/pricing']))
    const result = await run()
    expect(result).toMatchObject({ total: 2, added: 2 })
    expect(await pages()).toEqual([
      { url: 'https://docs.example.com/docs/a', status: 'pending' },
      { url: 'https://docs.example.com/docs/b', status: 'pending' },
    ])
    expect(await sql`SELECT pages_found, page_cap FROM kb_url_sites WHERE id = ${siteId}`).toEqual([{ pages_found: 2, page_cap: 2 }])
    expect(await sql`SELECT total FROM kb_sync_jobs WHERE site_id = ${siteId}`).toEqual([{ total: 2 }])
    expect(h.map).toHaveBeenCalledWith('https://docs.example.com/docs', expect.objectContaining({ limit: MAP_LIMIT, sitemap: 'include', includeSubdomains: false, ignoreQueryParameters: true }))
  })

  it('stops at the workspace page room', async () => {
    await sql`INSERT INTO kb_url_sites (org_id, host, path_prefix, root_url, page_cap) VALUES (${org}, 'other.example.com', '/', 'https://other.example.com/', 9700)`
    h.map.mockResolvedValue(links(Array.from({ length: 600 }, (_, i) => `/docs/p${String(i).padStart(4, '0')}`)))
    const result = await run()
    expect(result.total).toBe(300)
    expect((await pages())).toHaveLength(300)
  })

  it('stores 5,000 addresses and adds only new ones when run again', async () => {
    const first = Array.from({ length: 5_000 }, (_, i) => `/docs/p${i}`)
    h.map.mockResolvedValue(links(first.slice(0, 4_000)))
    expect(await run()).toMatchObject({ total: 4_000, added: 4_000 })
    h.map.mockResolvedValue(links(first))
    expect(await run()).toMatchObject({ total: 5_000, added: 1_000 })
    expect(await pages()).toHaveLength(5_000)
  })

  it('marks a page the workspace already imported as imported instead of reading it again', async () => {
    const [{ id: sourceId }] = await sql<{ id: number }[]>`
      INSERT INTO kb_sources (org_id, filename, file_type, size_bytes) VALUES (${org}, 'https://docs.example.com/docs/a', 'url', 1) RETURNING id`
    h.map.mockResolvedValue(links(['/docs/a', '/docs/b']))
    await run()
    expect(await sql`SELECT url, status, source_id FROM kb_url_pages WHERE site_id = ${siteId} ORDER BY url`).toEqual([
      { url: 'https://docs.example.com/docs/a', status: 'ingested', source_id: sourceId },
      { url: 'https://docs.example.com/docs/b', status: 'pending', source_id: null },
    ])
    expect(await sql`SELECT progress FROM kb_sync_jobs WHERE site_id = ${siteId}`).toEqual([{ progress: 1 }])
  })

  it('reports nothing in scope when the map only lists another host', async () => {
    h.map.mockResolvedValue(links(['/docs/a', '/docs/b'], 'www.other-site.com'))
    h.startCrawl.mockResolvedValue({ id: 'crawl-1' })
    const result = await run()
    // Nothing belonged to the site, so a crawl is tried once; with no result yet the site stays empty.
    expect(result.crawl).toBeDefined()
    expect(await pages()).toEqual([])
    await sql`UPDATE kb_url_sites SET last_crawl_fallback_at = now() WHERE id = ${siteId}`
    expect(await run()).toMatchObject({ total: 0, noPagesReason: 'none_in_scope' })
  })

  it('starts a crawl with the pinned options when the map is full, and not again within a week', async () => {
    h.map.mockResolvedValue(links(Array.from({ length: MAP_LIMIT }, (_, i) => `/docs/p${i}`)))
    h.startCrawl.mockResolvedValue({ id: 'crawl-9' })
    const first = await run()
    expect(first.crawl).toMatchObject({ remoteId: 'crawl-9' })
    expect(h.startCrawl).toHaveBeenCalledTimes(1)
    expect(h.startCrawl).toHaveBeenCalledWith('https://docs.example.com/docs', {
      ...CRAWL_OPTIONS_BASE,
      includePaths: ['^/docs(/|$)'],
      limit: 1_000,
    })
    expect(await sql`SELECT remote_id, status FROM kb_url_batches WHERE site_id = ${siteId}`).toEqual([{ remote_id: 'crawl:crawl-9', status: 'running' }])
    expect(await sql`SELECT sum(pages)::int AS n FROM kb_scrape_usage WHERE org_id = ${org}`).toEqual([{ n: 1_000 }])
    expect(await sql`SELECT last_crawl_fallback_at IS NOT NULL AS set FROM kb_url_sites WHERE id = ${siteId}`).toEqual([{ set: true }])
    // The crawl's pages keep the site's allowance, even though the map pages hit the cap.
    h.startCrawl.mockClear()
    expect((await run()).crawl).toBeUndefined()
    expect(h.startCrawl).not.toHaveBeenCalled()
  }, 60_000)

  it('limits the crawl to what is left of today', async () => {
    process.env.KB_SITE_IMPORT_DAILY_PAGES = '300'
    await sql`INSERT INTO kb_scrape_usage (org_id, day, pages) VALUES (${org}, current_date, 250)`
    h.map.mockResolvedValue(links([]))
    h.startCrawl.mockResolvedValue({ id: 'crawl-2' })
    await run()
    expect(h.startCrawl.mock.calls[0][1]).toMatchObject({ limit: 50 })
  })

  it('does not start a crawl when no pages are left for today', async () => {
    process.env.KB_SITE_IMPORT_DAILY_PAGES = '10'
    await sql`INSERT INTO kb_scrape_usage (org_id, day, pages) VALUES (${org}, current_date, 10)`
    h.map.mockResolvedValue(links([]))
    expect(await run()).toMatchObject({ total: 0, noPagesReason: 'none_in_scope' })
    expect(h.startCrawl).not.toHaveBeenCalled()
  })

  it('records the failure and starts no crawl when the crawl request fails', async () => {
    h.map.mockResolvedValue(links([]))
    h.startCrawl.mockRejectedValue(new Error('boom'))
    expect((await run()).crawl).toBeUndefined()
    expect(await sql`SELECT status FROM kb_url_batches WHERE site_id = ${siteId}`).toEqual([{ status: 'abandoned' }])
    expect(await sql`SELECT last_crawl_fallback_at IS NULL AS unset FROM kb_url_sites WHERE id = ${siteId}`).toEqual([{ unset: true }])
  })

  it('stops with the generic message when the root no longer resolves to a public address', async () => {
    h.lookup.mockResolvedValue([{ address: '10.0.0.5', family: 4 }])
    await expect(run()).rejects.toThrow()
    expect(h.map).not.toHaveBeenCalled()
  })

  it('writes nothing when the job was taken over', async () => {
    h.map.mockResolvedValue(links(['/docs/a']))
    await sql`DELETE FROM kb_sync_jobs`
    await enqueueKbSyncJob({ orgId: org, kind: 'url_site', siteId })
    const job = (await claimNextKbSyncJob('site'))!
    await expect(discoverSite({ id: job.id, attempt: job.attempts + 1 }, await loadSite())).rejects.toThrow()
    expect(await pages()).toEqual([])
  })
})
