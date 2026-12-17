import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import { ArticleCapReachedError, articleHeadroom, assertWithinArticleCap } from '@/lib/db/queries/kb-article-cap'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ getDb: vi.fn() }))
vi.mock('@/lib/db/drizzle', () => ({ getDb: h.getDb }))

/**
 * Migration 0116 keeps a running article count per workspace.
 * Runs against a real PostgreSQL in its own schema with cut-down tables; the
 * migration file is applied as written, one statement at a time.
 */

const migrationSql = fs.readFileSync(path.resolve('drizzle', '0116_kb_org_article_counts.sql'), 'utf8')
const statements = migrationSql.split('--> statement-breakpoint').filter((part) => part.trim())
const url = process.env.TEST_ACTIVITY_DATABASE_URL
const schema = `kbcounts_${randomUUID().replaceAll('-', '')}`

describe('article count migration file', () => {
  it('creates the table and functions, then the triggers, then seeds last', () => {
    const joined = statements.map((s) => s.trim())
    const index = (needle: string) => joined.findIndex((s) => s.includes(needle))
    expect(index('CREATE TABLE IF NOT EXISTS kb_org_article_counts')).toBe(0)
    expect(index('REFERENCING NEW TABLE AS new_rows')).toBeGreaterThan(0)
    expect(index('REFERENCING OLD TABLE AS old_rows')).toBeGreaterThan(0)
    const seed = index('ON CONFLICT (org_id) DO UPDATE SET n = EXCLUDED.n')
    expect(seed).toBe(joined.length - 1)
    expect(index('REFERENCING NEW TABLE AS new_rows')).toBeLessThan(seed)
    expect(index('REFERENCING OLD TABLE AS old_rows')).toBeLessThan(seed)
  })
})

describe.skipIf(!url)('article counts on PostgreSQL', () => {
  let admin: postgres.Sql
  let client: postgres.Sql

  const apply = async () => {
    for (const statement of statements) await client.unsafe(statement)
  }
  const count = async (orgId: number) => {
    const rows = await client`SELECT n FROM kb_org_article_counts WHERE org_id = ${orgId}`
    return rows.length === 0 ? null : (rows[0].n as number)
  }
  const addArticles = async (orgId: number, n: number) => {
    await client`INSERT INTO kb_articles (org_id, question) SELECT ${orgId}, 'q' || g FROM generate_series(1, ${n}::int) g`
  }

  beforeAll(async () => {
    admin = postgres(url!, { max: 1, onnotice: () => {} })
    await admin`CREATE SCHEMA ${admin(schema)}`
    client = postgres(url!, {
      max: 1,
      prepare: false,
      onnotice: () => {},
      connection: { search_path: `${schema},public,pg_catalog`, lock_timeout: 5_000, statement_timeout: 8_000 },
    })
    await client`CREATE TABLE orgs (id serial primary key)`
    await client`CREATE TABLE kb_articles (id serial primary key, org_id int not null references orgs(id), question text not null)`
  })

  afterAll(async () => {
    await client?.end()
    if (admin) {
      await admin`DROP SCHEMA IF EXISTS ${admin(schema)} CASCADE`
      await admin.end()
    }
  })

  beforeEach(async () => {
    await client`DROP TRIGGER IF EXISTS trg_kb_org_article_counts_insert ON kb_articles`
    await client`DROP TRIGGER IF EXISTS trg_kb_org_article_counts_delete ON kb_articles`
    await client`DROP TABLE IF EXISTS kb_org_article_counts`
    await client`TRUNCATE kb_articles, orgs RESTART IDENTITY CASCADE`
    await client`INSERT INTO orgs DEFAULT VALUES`
    await client`INSERT INTO orgs DEFAULT VALUES`
  })

  it('adds three for a statement that inserts three, then subtracts one for a delete of one', async () => {
    await apply()
    await client`INSERT INTO kb_articles (org_id, question) VALUES (1, 'a'), (1, 'b'), (1, 'c')`
    expect(await count(1)).toBe(3)
    await client`DELETE FROM kb_articles WHERE question = 'b'`
    expect(await count(1)).toBe(2)
  })

  it('adds fifty for one multi-row insert of fifty', async () => {
    await apply()
    await addArticles(1, 50)
    expect(await count(1)).toBe(50)
  })

  it('moves two workspaces independently when one statement touches both', async () => {
    await apply()
    await client`INSERT INTO kb_articles (org_id, question) VALUES (1, 'a'), (1, 'b'), (2, 'c')`
    expect(await count(1)).toBe(2)
    expect(await count(2)).toBe(1)
    await client`DELETE FROM kb_articles WHERE question IN ('a', 'b', 'c')`
    expect(await count(1)).toBe(0)
    expect(await count(2)).toBe(0)
  })

  it('seeds each workspace with the number of articles that already exist', async () => {
    await addArticles(1, 7)
    await addArticles(2, 2)
    await apply()
    expect(await count(1)).toBe(7)
    expect(await count(2)).toBe(2)
  })

  it('applies twice without changing the counts', async () => {
    await addArticles(1, 4)
    await apply()
    await apply()
    expect(await count(1)).toBe(4)
    await client`INSERT INTO kb_articles (org_id, question) VALUES (1, 'x')`
    expect(await count(1)).toBe(5)
  })

  it('never goes below zero and still counts later inserts after the row is gone', async () => {
    await apply()
    await addArticles(1, 2)
    await client`DELETE FROM kb_org_article_counts WHERE org_id = 1`
    await client`DELETE FROM kb_articles WHERE org_id = 1`
    expect(await count(1)).toBeNull()
    await client`INSERT INTO kb_articles (org_id, question) VALUES (1, 'again')`
    expect(await count(1)).toBe(1)
    await client`UPDATE kb_org_article_counts SET n = 0 WHERE org_id = 1`
    await client`DELETE FROM kb_articles WHERE org_id = 1`
    expect(await count(1)).toBe(0)
  })

  it('lets a workspace be removed after its articles and count row are cleared', async () => {
    await apply()
    await addArticles(1, 3)
    await client`DELETE FROM kb_articles WHERE org_id = 1`
    await client`DELETE FROM kb_org_article_counts WHERE org_id = 1`
    await client`DELETE FROM orgs WHERE id = 1`
    expect(await count(1)).toBeNull()
  })

  it('removes the count row when the workspace is deleted', async () => {
    await apply()
    await client`DELETE FROM orgs WHERE id = 2`
    await addArticles(1, 1)
    await client`DELETE FROM kb_articles`
    await client`DELETE FROM orgs WHERE id = 1`
    expect(await count(1)).toBeNull()
  })

  describe('cap check and headroom read the counter', () => {
    const setCount = async (orgId: number, n: number) => {
      await apply()
      await client`INSERT INTO kb_org_article_counts (org_id, n) VALUES (${orgId}, ${n}) ON CONFLICT (org_id) DO UPDATE SET n = EXCLUDED.n`
    }

    it('refuses an add that would pass the cap and allows one that lands on it', async () => {
      await setCount(1, 8)
      const db = drizzle(client)
      await expect(db.transaction((tx) => assertWithinArticleCap(tx, 1, 10, 3))).rejects.toBeInstanceOf(ArticleCapReachedError)
      await expect(db.transaction((tx) => assertWithinArticleCap(tx, 1, 10, 2))).resolves.toBeUndefined()
    })

    it('treats a workspace with no counter row as empty', async () => {
      await apply()
      await client`DELETE FROM kb_org_article_counts WHERE org_id = 1`
      const db = drizzle(client)
      await expect(db.transaction((tx) => assertWithinArticleCap(tx, 1, 10, 10))).resolves.toBeUndefined()
      await expect(db.transaction((tx) => assertWithinArticleCap(tx, 1, 10, 11))).rejects.toBeInstanceOf(ArticleCapReachedError)
      await expect(articleHeadroom(db, 1, 10)).resolves.toBe(10)
    })

    it('reports the room left, and zero once the workspace is over the cap', async () => {
      const db = drizzle(client)
      await setCount(1, 8)
      await expect(articleHeadroom(db, 1, 10)).resolves.toBe(2)
      await setCount(1, 12)
      await expect(articleHeadroom(db, 1, 10)).resolves.toBe(0)
    })
  })

  describe('countArticles reads the counter', () => {
    it('counts four inserts minus one delete as three, and a workspace with no articles as zero', async () => {
      await apply()
      const [{ id: busy }] = await client`INSERT INTO orgs DEFAULT VALUES RETURNING id`
      const [{ id: empty }] = await client`INSERT INTO orgs DEFAULT VALUES RETURNING id`
      await addArticles(busy as number, 4)
      await client`DELETE FROM kb_articles WHERE id = (SELECT min(id) FROM kb_articles WHERE org_id = ${busy})`
      h.getDb.mockReturnValue(drizzle(client))
      const { countArticles } = await import('@/lib/db/queries/kb')
      await expect(countArticles(busy as number)).resolves.toBe(3)
      await expect(countArticles(empty as number)).resolves.toBe(0)
    })
  })
})
