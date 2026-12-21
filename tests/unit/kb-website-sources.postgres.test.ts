import { randomUUID } from 'node:crypto'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { runMigrations } from '@/lib/db/migrate'
import { listWebsiteSources } from '@/lib/db/queries/kb-url-sites'
import { countKBSourceTotals } from '@/lib/db/queries/kb-sources'
import * as schema from '@/lib/db/schema'
import { createOwnDatabase, type OwnDatabase } from './helpers/pg-own-database'

const h = vi.hoisted(() => ({ getDb: vi.fn() }))
vi.mock('@/lib/db/drizzle', () => ({ getDb: h.getDb }))
const databaseUrl = process.env.TEST_ACTIVITY_DATABASE_URL

describe.skipIf(!databaseUrl)('website source listing on PostgreSQL', () => {
  let own: OwnDatabase
  let sql: postgres.Sql

  beforeAll(async () => {
    own = await createOwnDatabase(databaseUrl!, `kb_site_list_${randomUUID().replaceAll('-', '')}`)
    sql = postgres(own.url, {
      max: 1, prepare: false, onnotice: () => {}, connection: { lock_timeout: 10_000, statement_timeout: 15_000 },
    })
    h.getDb.mockReturnValue(drizzle(sql, { schema }))
    await runMigrations()
  }, 120_000)

  afterAll(async () => {
    try {
      await sql?.end({ timeout: 5 })
    } finally {
      await own?.drop()
    }
  })

  it('aggregates pages, linked articles, and the latest job for each active site in the workspace', async () => {
    const [workspace, otherWorkspace] = await sql<{ id: number }[]>`
      INSERT INTO orgs (name) VALUES ('Website owner'), ('Another workspace') RETURNING id
    `
    const host = 'docs.example.org'
    const rootUrl = 'https://docs.example.org/guide'
    const [first, second, _deleting, foreign] = await sql<{ id: number }[]>`
      INSERT INTO kb_url_sites (org_id, host, root_url, path_prefix, page_cap, pages_found, status)
      VALUES
        (${workspace.id}, ${host}, ${rootUrl}, '/guide', 100, 29, 'active'),
        (${workspace.id}, ${host}, 'https://docs.example.org/reference', '/reference', 100, 1, 'active'),
        (${workspace.id}, ${host}, 'https://docs.example.org/old', '/old', 100, 0, 'deleting'),
        (${otherWorkspace.id}, ${host}, ${rootUrl}, '/guide', 100, 1, 'active')
      RETURNING id
    `
    const [source, foreignSource] = await sql<{ id: number }[]>`
      INSERT INTO kb_sources (org_id, filename, file_type, size_bytes, chunk_count) VALUES
        (${workspace.id}, ${rootUrl}, 'url', 100, 91),
        (${otherWorkspace.id}, ${rootUrl}, 'url', 100, 42)
      RETURNING id
    `
    const model = 'text-embedding-3-small'
    await sql`
      INSERT INTO kb_articles (org_id, question, answer, source_id, embedding, model, published) VALUES
        (${workspace.id}, 'Setup', 'Open settings', ${source.id}, '[]', ${model}, 1),
        (${workspace.id}, 'Install', 'Follow instructions', ${source.id}, '[]', ${model}, 0),
        (${otherWorkspace.id}, 'Other workspace', 'Another source', ${foreignSource.id}, '[]', ${model}, 1)
    `

    await sql`
      INSERT INTO kb_url_pages (org_id, site_id, url, status, source_id)
      VALUES
        (${workspace.id}, ${first.id}, ${rootUrl}, 'ingested', ${source.id}),
        (${workspace.id}, ${first.id}, ${rootUrl + '/setup'}, 'ingested', ${source.id}),
        (${workspace.id}, ${first.id}, ${rootUrl + '/install'}, 'pending', NULL),
        (${workspace.id}, ${first.id}, ${rootUrl + '/faq'}, 'scraping', NULL),
        (${workspace.id}, ${first.id}, ${rootUrl + '/billing'}, 'scraped', NULL),
        (${workspace.id}, ${first.id}, ${rootUrl + '/extra'}, 'over_cap', NULL),
        (${workspace.id}, ${first.id}, ${rootUrl + '/old'}, 'skipped', NULL),
        (${workspace.id}, ${first.id}, ${rootUrl + '/transferred'}, 'ingested', ${foreignSource.id}),
        (${workspace.id}, ${second.id}, 'https://docs.example.org/reference', 'pending', NULL),
        (${otherWorkspace.id}, ${foreign.id}, ${rootUrl}, 'ingested', ${foreignSource.id})
    `
    await sql`
      INSERT INTO kb_url_pages (org_id, site_id, url, status, title, last_error)
      SELECT ${workspace.id}, ${first.id}, ${rootUrl} || '/example-' || number, 'failed', 'Guide ' || number, 'Unable to read page'
      FROM generate_series(1, 21) AS number
    `
    const due = '2026-12-19T00:00:00Z'
    await sql`
      INSERT INTO kb_sync_jobs (org_id, site_id, site_host, kind, status, progress, total, current_item, created_at, not_before)
      VALUES
        (${workspace.id}, ${first.id}, ${host}, 'url_site', 'succeeded', 17, 17, NULL, '2026-12-18T00:00:00Z', NULL),
        (${workspace.id}, ${first.id}, ${host}, 'url_site', 'queued', 9, 29, 'Setup', '2026-12-18T01:00:00Z', ${due}),
        (${workspace.id}, NULL, NULL, 'notion', 'queued', 100, 100, 'Notion', '2026-12-18T02:00:00Z', NULL),
        (${otherWorkspace.id}, ${foreign.id}, ${host}, 'url_site', 'queued', 12, 12, 'Another workspace', '2026-12-18T03:00:00Z', NULL)
    `

    const list = await listWebsiteSources(workspace.id)
    expect(list.map(({ id }) => id).sort()).toEqual([first.id, second.id].sort())
    const details = list.find(({ id }) => id === first.id)
    expect(details).toMatchObject({
      rootUrl,
      pathPrefix: '/guide',
      pagesFound: 29,
      status: 'active',
      counts: { ingested: 3, failed: 21, pending: 3, overCap: 1, skipped: 1 },
      articleCount: 2,
      job: { status: 'queued', progress: 9, total: 29, currentItem: 'Setup' },
    })
    expect(new Date(details!.job!.notBefore!).toISOString()).toBe(new Date(due).toISOString())
    expect(details?.failedPages).toHaveLength(20)
    expect(details?.failedPages?.every(({ url, title, lastError }) =>
      url.startsWith(rootUrl + '/example-') && title?.startsWith('Guide ') && lastError === 'Unable to read page',
    )).toBe(true)
    expect(list.find(({ id }) => id === second.id)).toMatchObject({
      counts: { ingested: 0, failed: 0, pending: 1, overCap: 0, skipped: 0 },
      articleCount: 0,
      job: null,
    })
    expect((await listWebsiteSources(otherWorkspace.id)).map(({ id }) => id)).toEqual([foreign.id])
  })

  it('counts each website once and leaves its page sources out of the source total', async () => {
    const [org] = await sql<{ id: number }[]>`INSERT INTO orgs (name) VALUES ('Totals owner') RETURNING id`
    const [other] = await sql<{ id: number }[]>`INSERT INTO orgs (name) VALUES ('Totals other') RETURNING id`
    const site = async (owner: number, host: string, status = 'active') =>
      (await sql<{ id: number }[]>`
        INSERT INTO kb_url_sites (org_id, host, path_prefix, root_url, page_cap, status)
        VALUES (${owner}, ${host}, '/', ${'https://' + host}, 5000, ${status}) RETURNING id`)[0]
    const source = async (owner: number, name: string, chunks: number) =>
      (await sql<{ id: number }[]>`
        INSERT INTO kb_sources (org_id, filename, file_type, size_bytes, chunk_count)
        VALUES (${owner}, ${name}, 'url', 1, ${chunks}) RETURNING id`)[0]
    const mine = await site(org.id, 'totals-a.example.com')
    await site(org.id, 'totals-b.example.com', 'deleting')
    const theirs = await site(other.id, 'totals-c.example.com')
    const standalone = await source(org.id, 'https://totals-a.example.com/standalone', 5)
    const pageOne = await source(org.id, 'https://totals-a.example.com/one', 3)
    const pageTwo = await source(org.id, 'https://totals-a.example.com/two', 4)
    const foreignPage = await source(other.id, 'https://totals-c.example.com/one', 9)
    await sql`
      INSERT INTO kb_url_pages (org_id, site_id, url, status, source_id) VALUES
        (${org.id}, ${mine.id}, 'https://totals-a.example.com/one', 'ingested', ${pageOne.id}),
        (${org.id}, ${mine.id}, 'https://totals-a.example.com/two', 'ingested', ${pageTwo.id}),
        (${other.id}, ${theirs.id}, 'https://totals-c.example.com/one', 'ingested', ${foreignPage.id})
    `
    expect(standalone.id).toBeGreaterThan(0)
    // One standalone source plus one active website; the deleting site and the other workspace do not count.
    expect(await countKBSourceTotals(org.id)).toEqual({ sources: 2, chunks: 12 })
    // The other workspace has one website and no standalone source.
    expect(await countKBSourceTotals(other.id)).toEqual({ sources: 1, chunks: 9 })
  })
})
