import { randomUUID } from 'node:crypto'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { COVERAGE_MAX_ARTICLES } from '@/lib/kb/coverage'

const h = vi.hoisted(() => ({ getDb: vi.fn() }))
vi.mock('@/lib/db/drizzle', () => ({ getDb: h.getDb }))

// The summary counts must cover every article in the workspace even though the
// per-title list is capped. That is query behaviour, so it runs on real
// PostgreSQL against cut-down tables.

const url = process.env.TEST_ACTIVITY_DATABASE_URL
const schema = `kbcov_${randomUUID().replaceAll('-', '')}`
const EXTRA = 5

describe.skipIf(!url)('knowledge coverage counts on PostgreSQL', () => {
  let admin: postgres.Sql
  let client: postgres.Sql

  beforeAll(async () => {
    admin = postgres(url!, { max: 1, onnotice: () => {} })
    await admin`CREATE SCHEMA ${admin(schema)}`
    client = postgres(url!, {
      max: 2,
      prepare: false,
      onnotice: () => {},
      connection: { search_path: `${schema},public,pg_catalog`, lock_timeout: 5_000, statement_timeout: 30_000 },
    })
    await client`CREATE TABLE orgs (id int primary key, embedding_model_in_use text)`
    await client`CREATE TABLE kb_sources (id serial primary key, org_id int not null, filename text, file_type text)`
    await client`CREATE TABLE kb_articles (
      id serial primary key, org_id int not null, question text not null default 'q',
      embedding_vec text, model text not null default 'm-current', published int not null default 1,
      source_id int, source_ticket_id int, sort_at timestamptz
    )`
    await client`INSERT INTO orgs VALUES (1, 'm-current'), (2, 'm-current')`
    await client`INSERT INTO kb_sources (id, org_id, filename, file_type) VALUES (1, 1, 'a.pdf', 'pdf'), (2, 1, 'b.md', 'md'), (3, 2, 'c.md', 'md')`

    const total = COVERAGE_MAX_ARTICLES + EXTRA
    // Newest rows first by sort_at. The oldest EXTRA rows fall outside the cap
    // and are all unpublished or not searchable, with their own sources.
    await client`
      INSERT INTO kb_articles (org_id, question, embedding_vec, model, published, source_id, sort_at)
      SELECT 1, 'article ' || n,
        CASE WHEN n > ${COVERAGE_MAX_ARTICLES} AND n % 2 = 0 THEN NULL ELSE '[1]' END,
        CASE WHEN n > ${COVERAGE_MAX_ARTICLES} AND n % 2 = 1 THEN 'm-old' ELSE 'm-current' END,
        CASE WHEN n > ${COVERAGE_MAX_ARTICLES} AND n % 2 = 0 THEN 0 ELSE 1 END,
        CASE WHEN n > ${COVERAGE_MAX_ARTICLES} THEN 2 WHEN n % 2 = 0 THEN 1 ELSE NULL END,
        now() - (n || ' minutes')::interval
      FROM generate_series(1, ${total}::int) AS n`
    // Another workspace's rows must not be counted.
    await client`
      INSERT INTO kb_articles (org_id, question, embedding_vec, published, source_id)
      SELECT 2, 'other ' || n, NULL, 0, 3 FROM generate_series(1, 10) AS n`

    h.getDb.mockReturnValue(drizzle(client))
  })

  afterAll(async () => {
    await client?.end()
    if (admin) {
      await admin`DROP SCHEMA IF EXISTS ${admin(schema)} CASCADE`
      await admin.end()
    }
  })

  it('counts every article in the workspace while the title list stays capped', async () => {
    const { getKnowledgeCoverage } = await import('@/lib/db/queries/kb-coverage')
    const c = await getKnowledgeCoverage(1)

    const stale = [...Array(EXTRA).keys()].map((i) => COVERAGE_MAX_ARTICLES + 1 + i)
    const unpublished = stale.filter((n) => n % 2 === 0).length
    const notSearchable = stale.filter((n) => n % 2 === 1).length

    expect(c.truncated).toBe(true)
    expect(c.groups.flatMap((g) => g.items)).toHaveLength(COVERAGE_MAX_ARTICLES)
    expect(c.summary).toEqual({
      total: COVERAGE_MAX_ARTICLES + EXTRA,
      live: COVERAGE_MAX_ARTICLES,
      unpublished,
      notSearchable,
      sources: 2,
    })
  })

  it('does not count another workspace and leaves a small workspace untruncated', async () => {
    const { getKnowledgeCoverage } = await import('@/lib/db/queries/kb-coverage')
    const c = await getKnowledgeCoverage(2)
    expect(c.truncated).toBe(false)
    expect(c.summary).toEqual({ total: 10, live: 0, unpublished: 10, notSearchable: 0, sources: 1 })
  })
})
