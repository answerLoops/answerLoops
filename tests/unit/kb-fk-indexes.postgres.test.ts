import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

/**
 * Migration 0112 indexes the article references that bulk deletes follow.
 * Runs against a real PostgreSQL in its own schema with cut-down tables.
 */

const migrationSql = fs.readFileSync(path.resolve('drizzle', '0112_kb_reference_indexes.sql'), 'utf8')
const statements = (sql: string) => sql.split('--> statement-breakpoint').filter((part) => part.trim())
const url = process.env.TEST_ACTIVITY_DATABASE_URL
const schema = `kbfkidx_${randomUUID().replaceAll('-', '')}`

describe('article reference indexes migration', () => {
  it('creates exactly the two partial indexes, idempotently', () => {
    const parts = statements(migrationSql)
    expect(parts).toHaveLength(3)
    expect(parts[0]).toContain("SET LOCAL statement_timeout = '2h'")
    expect(parts[1]).toContain('CREATE INDEX IF NOT EXISTS idx_kb_articles_superseded_by')
    expect(parts[2]).toContain('CREATE INDEX IF NOT EXISTS idx_kb_review_items_article')
    expect(migrationSql).not.toMatch(/CONCURRENTLY/i)
  })
})

describe.skipIf(!url)('article reference indexes on PostgreSQL', () => {
  let admin: postgres.Sql
  let client: postgres.Sql

  const apply = async () => {
    for (const statement of statements(migrationSql)) await client.unsafe(statement)
  }

  const plan = async (query: string) =>
    client.begin(async (tx) => {
      await tx.unsafe('SET LOCAL enable_seqscan = off')
      const rows = await tx.unsafe(`EXPLAIN ${query}`)
      return rows.map((r) => r['QUERY PLAN'] as string).join('\n')
    })

  beforeAll(async () => {
    admin = postgres(url!, { max: 1, onnotice: () => {} })
    await admin`CREATE SCHEMA ${admin(schema)}`
    client = postgres(url!, {
      max: 1,
      prepare: false,
      onnotice: () => {},
      connection: { search_path: `${schema},public,pg_catalog`, statement_timeout: 8_000 },
    })
    await client.unsafe(`CREATE TABLE kb_articles (
      id serial primary key, org_id integer NOT NULL DEFAULT 1,
      superseded_by_article_id integer REFERENCES kb_articles(id) ON DELETE SET NULL)`)
    await client.unsafe(`CREATE TABLE kb_review_items (
      id serial primary key, org_id integer NOT NULL DEFAULT 1,
      article_id integer REFERENCES kb_articles(id) ON DELETE SET NULL)`)
    await apply()
  })

  afterAll(async () => {
    await admin`DROP SCHEMA IF EXISTS ${admin(schema)} CASCADE`
    await client?.end()
    await admin?.end()
  })

  it('applies a second time without error', async () => {
    await expect(apply()).resolves.toBeUndefined()
    const rows = await client`SELECT indexname FROM pg_indexes WHERE schemaname = ${schema} ORDER BY indexname`
    const names = rows.map((r) => r.indexname)
    expect(names).toContain('idx_kb_articles_superseded_by')
    expect(names).toContain('idx_kb_review_items_article')
  })

  it('the lookup that follows an article delete into other articles uses its index', async () => {
    const text = await plan('SELECT 1 FROM kb_articles WHERE superseded_by_article_id = 1')
    expect(text).toContain('idx_kb_articles_superseded_by')
  })

  it('the lookup that follows an article delete into review items uses its index', async () => {
    const text = await plan('SELECT id FROM kb_review_items WHERE article_id = 1')
    expect(text).toContain('idx_kb_review_items_article')
  })

  it('deleting a referenced article clears the references', async () => {
    const [a] = await client`INSERT INTO kb_articles DEFAULT VALUES RETURNING id`
    await client`INSERT INTO kb_articles (superseded_by_article_id) VALUES (${a.id})`
    await client`INSERT INTO kb_review_items (article_id) VALUES (${a.id})`
    await client`DELETE FROM kb_articles WHERE id = ${a.id}`
    expect((await client`SELECT count(*)::int AS n FROM kb_articles WHERE superseded_by_article_id IS NOT NULL`)[0].n).toBe(0)
    expect((await client`SELECT count(*)::int AS n FROM kb_review_items WHERE article_id IS NOT NULL`)[0].n).toBe(0)
  })
})
