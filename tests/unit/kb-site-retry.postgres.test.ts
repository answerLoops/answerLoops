import { randomUUID } from 'node:crypto'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { runMigrations } from '@/lib/db/migrate'
import { retryFailedSitePages } from '@/lib/db/queries/kb-url-sites'
import { createOwnDatabase, type OwnDatabase } from './helpers/pg-own-database'

const h = vi.hoisted(() => ({ getDb: vi.fn() }))
vi.mock('@/lib/db/drizzle', () => ({ getDb: h.getDb }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

const url = process.env.TEST_ACTIVITY_DATABASE_URL

describe.skipIf(!url)('retrying failed site pages on PostgreSQL', () => {
  let own: OwnDatabase
  let sql: postgres.Sql
  let org: number
  let otherOrg: number
  let siteId: number
  let otherSiteId: number
  let counter = 0

  const addr = (name: string) => `https://docs.example.com/docs/${name}`
  const seed = async (name: string, status: string, lifetime: number, attempts = 3, site = siteId, owner = org) => {
    await sql`
      INSERT INTO kb_url_pages (org_id, site_id, url, status, scrape_attempts, lifetime_scrape_attempts, last_error)
      VALUES (${owner}, ${site}, ${addr(name)}, ${status}, ${attempts}, ${lifetime}, ${status === 'failed' ? 'could not be read' : null})`
  }
  const page = async (name: string, site = siteId) =>
    (await sql`SELECT * FROM kb_url_pages WHERE site_id = ${site} AND url = ${addr(name)}`)[0]

  beforeAll(async () => {
    own = await createOwnDatabase(url!, `kb_retry_${randomUUID().replaceAll('-', '')}`)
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
    await sql`DELETE FROM kb_url_sites`
    await sql`DELETE FROM orgs`
    const [a] = await sql<{ id: number }[]>`INSERT INTO orgs (name) VALUES (${`Retry ${++counter}`}) RETURNING id`
    const [b] = await sql<{ id: number }[]>`INSERT INTO orgs (name) VALUES (${`Retry other ${counter}`}) RETURNING id`
    org = a.id
    otherOrg = b.id
    const [s] = await sql<{ id: number }[]>`
      INSERT INTO kb_url_sites (org_id, host, path_prefix, root_url, page_cap)
      VALUES (${org}, 'docs.example.com', '/docs', 'https://docs.example.com/docs', 5000) RETURNING id`
    const [t] = await sql<{ id: number }[]>`
      INSERT INTO kb_url_sites (org_id, host, path_prefix, root_url, page_cap)
      VALUES (${otherOrg}, 'docs.example.com', '/docs', 'https://docs.example.com/docs', 5000) RETURNING id`
    siteId = s.id
    otherSiteId = t.id
  })

  it('puts failed pages back to pending with a fresh attempt count and clears the error', async () => {
    await seed('a', 'failed', 3)
    expect(await retryFailedSitePages(org, siteId)).toBe(1)
    expect(await page('a')).toMatchObject({ status: 'pending', scrape_attempts: 0, lifetime_scrape_attempts: 3, last_error: null })
  })

  it('leaves pages that are not failed untouched', async () => {
    for (const status of ['pending', 'scraped', 'ingested', 'skipped', 'over_cap']) await seed(status, status, 1, 1)
    expect(await retryFailedSitePages(org, siteId)).toBe(0)
    for (const status of ['pending', 'scraped', 'ingested', 'skipped', 'over_cap']) {
      expect(await page(status)).toMatchObject({ status, scrape_attempts: 1 })
    }
  })

  it('leaves a page that has used up its lifetime attempts as failed', async () => {
    await seed('worn', 'failed', 6)
    await seed('fresh', 'failed', 5)
    expect(await retryFailedSitePages(org, siteId)).toBe(1)
    expect(await page('worn')).toMatchObject({ status: 'failed', scrape_attempts: 3 })
    expect(await page('fresh')).toMatchObject({ status: 'pending' })
  })

  it('only touches the given site of the given workspace', async () => {
    await seed('a', 'failed', 1)
    await seed('a', 'failed', 1, 3, otherSiteId, otherOrg)
    expect(await retryFailedSitePages(org, siteId)).toBe(1)
    expect(await page('a', otherSiteId)).toMatchObject({ status: 'failed' })
    expect(await retryFailedSitePages(org, otherSiteId)).toBe(0)
    expect(await page('a', otherSiteId)).toMatchObject({ status: 'failed' })
  })
})
