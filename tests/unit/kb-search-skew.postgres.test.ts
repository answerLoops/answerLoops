import { randomUUID } from 'node:crypto'
import { getTableColumns } from 'drizzle-orm'
import type { PgTable } from 'drizzle-orm/pg-core'
import { drizzle } from 'drizzle-orm/postgres-js'
import fs from 'node:fs'
import path from 'node:path'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { ensureVectorExtension } from './helpers/pg-vector'
import { kbArticles, kbSources, orgs } from '@/lib/db/schema'

/**
 * Search in a workspace that holds most of the articles, next to a small one,
 * against a real PostgreSQL with pgvector: results stay close to an exact scan
 * and the planner uses the half-precision index.
 */

const h = vi.hoisted(() => ({ getDb: vi.fn() }))
vi.mock('@/lib/db/drizzle', () => ({ getDb: h.getDb }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))

const url = process.env.TEST_ACTIVITY_DATABASE_URL
const schema = `searchskew_${randomUUID().replaceAll('-', '')}`
const MODEL = 'text-embedding-3-small'
const BIG = 30_000
const SMALL = 50
const QUERIES = 20

const CLUSTERS = 300

describe.skipIf(!url)('search in a skewed workspace on PostgreSQL', () => {
  let admin: postgres.Sql
  let client: postgres.Sql
  let queries: number[][] = []
  const captured: { query: string; params: unknown[] }[] = []

  const createTable = async (table: PgTable, name: string) => {
    const columns = Object.values(getTableColumns(table)).map((c) =>
      c.name === 'id' ? 'id serial primary key' : `"${c.name}" ${c.getSQLType()}`
    )
    await client.unsafe(`CREATE TABLE ${name} (${columns.join(', ')})`)
  }

  beforeAll(async () => {
    admin = postgres(url!, { max: 1, onnotice: () => {} })
    await ensureVectorExtension(admin)
    await admin`CREATE SCHEMA ${admin(schema)}`
    client = postgres(url!, {
      prepare: false,
      onnotice: () => {},
      connection: { search_path: `${schema},public,pg_catalog`, statement_timeout: 120_000, maintenance_work_mem: '512MB' },
    })
    h.getDb.mockReturnValue(
      drizzle(client, { logger: { logQuery: (query, params) => captured.push({ query, params }) } })
    )
    await createTable(orgs, 'orgs')
    await createTable(kbArticles, 'kb_articles')
    await createTable(kbSources, 'kb_sources')
    await client`INSERT INTO orgs (id, name, embedding_model_in_use) VALUES (1, 'Large', ${MODEL}), (2, 'Small', ${MODEL})`

    // Vectors are generated in SQL. Fully independent random vectors in this
    // many dimensions are all about equally far apart, which no nearest-neighbour
    // index can rank, so the articles form clusters the way real topics do:
    // each is a shared centre plus its own noise, scaled to length one.
    await client.unsafe(`
      CREATE TABLE centres AS
        SELECT c, (SELECT array_agg((random() - 0.5)::real) FROM generate_series(1, 1536) g WHERE c > 0)::vector(1536) AS v
        FROM generate_series(1, ${CLUSTERS}) c;
      INSERT INTO kb_articles (org_id, question, answer, embedding, model, published, review_state, embedding_vec)
      SELECT CASE WHEN n <= ${BIG} THEN 1 ELSE 2 END, 'q' || n, 'a' || n, '[]', '${MODEL}', 1, 'current',
             l2_normalize(ctr.v + (SELECT array_agg((random() - 0.5)::real) FROM generate_series(1, 1536) g WHERE n > 0)::vector(1536))
      FROM generate_series(1, ${BIG + SMALL}) n JOIN centres ctr ON ctr.c = (n % ${CLUSTERS}) + 1`)

    // Build the index by running the migration file itself.
    const migration = fs.readFileSync(path.join(process.cwd(), 'drizzle', '0113_kb_halfvec_index.sql'), 'utf8')
    for (const statement of migration.split('--> statement-breakpoint')) {
      if (statement.trim()) await client.unsafe(statement)
    }
    // The size check for the exact fallback reads the per-workspace counter, which
    // this migration creates and seeds from the rows inserted above.
    const counter = fs.readFileSync(path.join(process.cwd(), 'drizzle', '0116_kb_org_article_counts.sql'), 'utf8')
    for (const statement of counter.split('--> statement-breakpoint')) {
      if (statement.trim()) await client.unsafe(statement)
    }
    await client`ANALYZE kb_articles`

    const rows = await client.unsafe(
      `SELECT l2_normalize(ctr.v + (SELECT array_agg((random() - 0.5)::real) FROM generate_series(1, 1536) g WHERE q > 0)::vector(1536))::text AS v
       FROM generate_series(1, ${QUERIES}) q
       JOIN centres ctr ON ctr.c = (q * 7 % ${CLUSTERS}) + 1`
    )
    queries = rows.map((r) => JSON.parse(String(r.v)) as number[])
  }, 600_000)

  afterAll(async () => {
    await admin`DROP SCHEMA IF EXISTS ${admin(schema)} CASCADE`
    await client?.end()
    await admin?.end()
  }, 120_000)

  it('finds most of the true nearest articles in the large workspace', async () => {
    const { searchArticles } = await import('@/lib/db/queries/kb')
    expect(queries).toHaveLength(QUERIES)
    let hits = 0
    for (const v of queries) {
      const literal = `[${v.join(',')}]`
      // Brute force: with index scans off the planner has to read every row.
      const exact = await client.begin(async (tx) => {
        await tx`select set_config('enable_indexscan', 'off', true)`
        return tx`SELECT id FROM kb_articles WHERE org_id = 1 AND published = 1
          ORDER BY embedding_vec::halfvec(1536) <=> ${literal}::halfvec(1536) LIMIT 10`
      })
      const truth = new Set(exact.map((r) => Number(r.id)))
      // A bar of -1 keeps every row, so the comparison is about ordering only.
      const found = await searchArticles(v, 10, 1, -1)
      expect(found.length).toBeGreaterThan(0)
      hits += found.slice(0, 10).filter((a) => truth.has(a.id)).length
    }
    expect(hits / (QUERIES * 10)).toBeGreaterThanOrEqual(0.9)
  }, 600_000)

  it('returns only the workspace asked for', async () => {
    const { searchArticles } = await import('@/lib/db/queries/kb')
    const found = await searchArticles(queries[0], 10, 2, -1)
    expect(found.length).toBe(10)
    const ids = await client`SELECT id FROM kb_articles WHERE org_id = 2`
    const allowed = new Set(ids.map((r) => Number(r.id)))
    expect(found.every((a) => allowed.has(a.id))).toBe(true)
  }, 120_000)

  it('plans the real search statement on the half-precision index', async () => {
    const { searchArticles } = await import('@/lib/db/queries/kb')
    captured.length = 0
    await searchArticles(queries[0], 10, 1, -1)
    const settings = captured.find((c) => /^select set_config\(/i.test(c.query))
    const search = captured.find(
      (c) => /^select/i.test(c.query) && c.query.includes('"kb_articles"') && c.query.includes('halfvec(1536) <=>')
    )
    expect(settings).toBeDefined()
    expect(search).toBeDefined()
    const plan = await client.begin(async (tx) => {
      await tx.unsafe(settings!.query, settings!.params as never[])
      return tx.unsafe(`EXPLAIN ${search!.query}`, search!.params as never[])
    })
    expect(plan.map((r) => r['QUERY PLAN']).join('\n')).toContain('idx_kb_articles_embedding_hv')
  }, 120_000)

  const exactTop = async (v: number[], n: number) => {
    const literal = `[${v.join(',')}]`
    const rows = await client.begin(async (tx) => {
      await tx`select set_config('enable_indexscan', 'off', true)`
      return tx`SELECT id FROM kb_articles WHERE org_id = 2 AND published = 1
        ORDER BY embedding_vec <=> ${literal}::vector LIMIT ${n}`
    })
    return rows.map((r) => Number(r.id))
  }

  it('returns the exact nearest three in the small workspace for every query', async () => {
    const { searchArticles } = await import('@/lib/db/queries/kb')
    for (const v of queries) {
      const found = await searchArticles(v, 3, 2, -1)
      expect(found.map((a) => a.id)).toEqual(await exactTop(v, 3))
    }
  }, 600_000)

  it('repeats a short search as an exact scan that matches brute force in the small workspace', async () => {
    const { searchArticles } = await import('@/lib/db/queries/kb')
    captured.length = 0
    // Asking for more articles than the workspace holds leaves the index path short.
    const found = await searchArticles(queries[1], SMALL + 10, 2, -1)
    expect(captured.some((c) => /with c as materialized/i.test(c.query))).toBe(true)
    expect(found.map((a) => a.id)).toEqual(await exactTop(queries[1], SMALL))
  }, 120_000)

  it('plans the exact scan without the half-precision index', async () => {
    const { searchArticles } = await import('@/lib/db/queries/kb')
    captured.length = 0
    await searchArticles(queries[2], SMALL + 10, 2, -1)
    const exact = captured.find((c) => /with c as materialized/i.test(c.query))
    expect(exact).toBeDefined()
    const plan = await client.unsafe(`EXPLAIN ${exact!.query}`, exact!.params as never[])
    const text = plan.map((r) => r['QUERY PLAN']).join('\n')
    expect(text).not.toMatch(/idx_kb_articles_embedding/)
    expect(text).toContain('CTE')
  }, 120_000)

  it('does not repeat the search when the index already returned enough', async () => {
    const { searchArticles } = await import('@/lib/db/queries/kb')
    captured.length = 0
    const found = await searchArticles(queries[3], 3, 2, -1)
    expect(found).toHaveLength(3)
    expect(captured.some((c) => /materialized/i.test(c.query))).toBe(false)
  }, 120_000)

  it('returns at most two results from one document and fills the rest from other articles', async () => {
    const { searchArticles, MAX_RESULTS_PER_DOCUMENT } = await import('@/lib/db/queries/kb')
    await client`INSERT INTO orgs (id, name, embedding_model_in_use) VALUES (3, 'Documents', ${MODEL})`
    const literal = `[${queries[4].join(',')}]`
    const noisy = (scale: number) =>
      `l2_normalize('${literal}'::vector + (SELECT array_agg(${scale} * (random() - 0.5))::vector(1536) FROM generate_series(1, 1536) g WHERE n > 0))`
    // Six sections of one imported page sit closest to the query; the other articles are a little further away.
    await client.unsafe(`
      INSERT INTO kb_articles (org_id, source_id, question, answer, embedding, model, published, review_state, embedding_vec)
      SELECT 3, 777, 'section ' || n, 'section answer ' || n, '[]', '${MODEL}', 1, 'current', ${noisy(0.001)}
      FROM generate_series(1, 6) n;
      INSERT INTO kb_articles (org_id, source_id, question, answer, embedding, model, published, review_state, embedding_vec)
      SELECT 3, CASE WHEN n <= 3 THEN NULL ELSE 800 + n END, 'other ' || n, 'other answer ' || n, '[]', '${MODEL}', 1, 'current', ${noisy(0.05)}
      FROM generate_series(1, 6) n`)
    const found = await searchArticles(queries[4], 4, 3, -1)
    expect(found).toHaveLength(4)
    expect(found.filter((a) => a.source_id === 777)).toHaveLength(MAX_RESULTS_PER_DOCUMENT)
    expect(found.filter((a) => a.source_id !== 777)).toHaveLength(4 - MAX_RESULTS_PER_DOCUMENT)
    expect(found.slice(0, 2).every((a) => a.source_id === 777)).toBe(true)
  }, 120_000)

  it('limits each Notion page, not the whole Notion workspace, and leaves articles with no page unlimited', async () => {
    const { searchArticles } = await import('@/lib/db/queries/kb')
    await client`INSERT INTO orgs (id, name, embedding_model_in_use) VALUES (4, 'Notion', ${MODEL})`
    await client`INSERT INTO kb_sources (id, org_id, file_type, filename) VALUES (900, 4, 'notion', 'Notion'), (901, 4, 'notion', 'Old Notion')`
    const literal = `[${queries[5].join(',')}]`
    const noisy = (scale: number) =>
      `l2_normalize('${literal}'::vector + (SELECT array_agg(${scale} * (random() - 0.5))::vector(1536) FROM generate_series(1, 1536) g WHERE n > 0))`
    // Source 900: five pages with three sections each. Source 901: six articles
    // written before migration 0118, so no page is recorded.
    await client.unsafe(`
      INSERT INTO kb_articles (org_id, source_id, source_doc_id, question, answer, embedding, model, published, review_state, embedding_vec)
      SELECT 4, 900, 'page-' || (n % 5), 'notion ' || n, 'notion answer ' || n, '[]', '${MODEL}', 1, 'current', ${noisy(0.001)}
      FROM generate_series(1, 15) n;
      INSERT INTO kb_articles (org_id, source_id, question, answer, embedding, model, published, review_state, embedding_vec)
      SELECT 4, 901, 'legacy ' || n, 'legacy answer ' || n, '[]', '${MODEL}', 1, 'current', ${noisy(0.002)}
      FROM generate_series(1, 6) n`)
    const found = await searchArticles(queries[5], 30, 4, -1)
    expect(found.filter((a) => a.source_id === 900)).toHaveLength(10)
    expect(found.filter((a) => a.source_id === 901)).toHaveLength(6)
  }, 120_000)
})
