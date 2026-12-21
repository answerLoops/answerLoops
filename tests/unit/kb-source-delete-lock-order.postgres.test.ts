import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ getDb: vi.fn() }))
vi.mock('@/lib/db/drizzle', () => ({ getDb: h.getDb }))

/**
 * An import adding an article to a source while that source is deleted.
 * The import holds the workspace's article lock (advisory lock, then the
 * counter row) and has not yet inserted; the delete starts; then the import
 * inserts its article for the source and commits. Every source delete takes
 * the same lock first, so it waits for the import and then removes the source
 * with all of its articles, the new one included, and the count ends right.
 *
 * Runs against a real PostgreSQL in its own schema with cut-down tables and
 * the article count migration (0116) applied as written.
 */

const migrationSql = fs.readFileSync(path.resolve('drizzle', '0116_kb_org_article_counts.sql'), 'utf8')
const migration = migrationSql.split('--> statement-breakpoint').filter((part) => part.trim())
const url = process.env.TEST_ACTIVITY_DATABASE_URL
const schema = `kblockorder_${randomUUID().replaceAll('-', '')}`
const ORG = 1

describe.skipIf(!url)('source deletes and imports on PostgreSQL', () => {
  let admin: postgres.Sql
  let client: postgres.Sql
  let sourceId: number

  const count = async () => {
    const rows = await client`SELECT n FROM kb_org_article_counts WHERE org_id = ${ORG}`
    return rows.length === 0 ? null : (rows[0].n as number)
  }
  const articlesOf = async (id: number) => (await client`SELECT id FROM kb_articles WHERE source_id = ${id}`).length

  // Resolves once one of this file's sessions is waiting on a lock, so the next step runs
  // while the delete is parked rather than before it started.
  const untilALockIsAwaited = async () => {
    for (let i = 0; i < 200; i++) {
      const [row] = await admin`SELECT count(*)::int AS n FROM pg_locks l
        JOIN pg_stat_activity a ON a.pid = l.pid
        WHERE NOT l.granted AND a.application_name = ${schema}`
      if (row.n > 0) return
      await new Promise((r) => setTimeout(r, 25))
    }
    throw new Error('no session started waiting on a lock')
  }

  beforeAll(async () => {
    admin = postgres(url!, { max: 1, onnotice: () => {} })
    await admin`CREATE SCHEMA ${admin(schema)}`
    client = postgres(url!, {
      max: 4,
      prepare: false,
      onnotice: () => {},
      connection: { search_path: `${schema},public,pg_catalog`, statement_timeout: 15_000, application_name: schema },
    })
    h.getDb.mockReturnValue(drizzle(client))
    await client`CREATE TABLE orgs (id serial primary key)`
    await client`CREATE TABLE kb_sources (id serial primary key, org_id int not null references orgs(id), filename text not null)`
    await client`CREATE TABLE kb_articles (
      id serial primary key,
      org_id int not null references orgs(id),
      question text not null,
      source_id int references kb_sources(id) ON DELETE CASCADE
    )`
    for (const statement of migration) await client.unsafe(statement)
  })

  afterAll(async () => {
    await client?.end()
    if (admin) {
      await admin`DROP SCHEMA IF EXISTS ${admin(schema)} CASCADE`
      await admin.end()
    }
  })

  beforeEach(async () => {
    await client`TRUNCATE kb_articles, kb_sources, kb_org_article_counts, orgs RESTART IDENTITY CASCADE`
    await client`INSERT INTO orgs DEFAULT VALUES`
    const [s] = await client`INSERT INTO kb_sources (org_id, filename) VALUES (${ORG}, 'guide.pdf') RETURNING id`
    sourceId = s.id
    const [other] = await client`INSERT INTO kb_sources (org_id, filename) VALUES (${ORG}, 'other.pdf') RETURNING id`
    await client`INSERT INTO kb_articles (org_id, question, source_id) VALUES (${ORG}, 'a', ${sourceId}), (${ORG}, 'b', ${sourceId})`
    await client`INSERT INTO kb_articles (org_id, question, source_id) VALUES (${ORG}, 'c', ${other.id})`
  })

  /**
   * Runs the import's transaction with the real article lock, starts `remove`
   * once the lock is held, inserts the import's article for the source while
   * the delete is waiting, then commits. Returns how each side ended.
   */
  async function importWhileDeleting(remove: () => Promise<unknown>) {
    const { lockArticleCounter } = await import('@/lib/db/queries/kb-article-cap')
    let deleting: Promise<unknown> | undefined
    const importing = h.getDb().transaction(async (tx: Parameters<typeof lockArticleCounter>[0]) => {
      await lockArticleCounter(tx, ORG)
      deleting = remove()
      // Keep the delete's outcome observable even if it fails before we await it.
      deleting.catch(() => {})
      await untilALockIsAwaited()
      await tx.execute(sql`INSERT INTO kb_articles (org_id, question, source_id) VALUES (${ORG}, 'new', ${sourceId})`)
    })
    const [imported, deleted] = await Promise.allSettled([
      importing,
      importing.then(
        () => deleting,
        () => deleting,
      ),
    ])
    return { imported, deleted }
  }

  const expectBothFinished = (outcome: { imported: PromiseSettledResult<unknown>; deleted: PromiseSettledResult<unknown> }) => {
    const failure = [outcome.imported, outcome.deleted].find((r) => r.status === 'rejected') as PromiseRejectedResult | undefined
    expect(failure?.reason).toBeUndefined()
  }

  it('deleteKBSource waits for the import, then removes the source and every article on it', async () => {
    const { deleteKBSource } = await import('@/lib/db/queries/kb-sources')
    expect(await count()).toBe(3)

    const outcome = await importWhileDeleting(() => deleteKBSource(sourceId, ORG))

    expectBothFinished(outcome)
    expect(await articlesOf(sourceId)).toBe(0)
    expect((await client`SELECT id FROM kb_sources WHERE id = ${sourceId}`).length).toBe(0)
    expect(await count()).toBe(1)
  })

  it('deleteKBSourcesByFilename waits for the import, then removes the source and every article on it', async () => {
    const { deleteKBSourcesByFilename } = await import('@/lib/db/queries/kb-sources')

    const outcome = await importWhileDeleting(() => deleteKBSourcesByFilename(ORG, 'guide.pdf'))

    expectBothFinished(outcome)
    expect(await articlesOf(sourceId)).toBe(0)
    expect(await count()).toBe(1)
  })

  it('a bulk source delete waits for the import, then removes the source and every article on it', async () => {
    const { bulkDeleteKb } = await import('@/lib/db/queries/kb-bulk-delete')

    const outcome = await importWhileDeleting(() => bulkDeleteKb(ORG, 'source', [sourceId]))

    expectBothFinished(outcome)
    expect(outcome.deleted).toEqual({ status: 'fulfilled', value: 1 })
    expect(await articlesOf(sourceId)).toBe(0)
    expect(await count()).toBe(1)
  })

  it('a delete that starts after the import inserted still finishes once the import commits', async () => {
    const { deleteKBSource } = await import('@/lib/db/queries/kb-sources')
    const { lockArticleCounter } = await import('@/lib/db/queries/kb-article-cap')
    let deleting: Promise<unknown> | undefined
    const importing = h.getDb().transaction(async (tx: Parameters<typeof lockArticleCounter>[0]) => {
      await lockArticleCounter(tx, ORG)
      await tx.execute(sql`INSERT INTO kb_articles (org_id, question, source_id) VALUES (${ORG}, 'new', ${sourceId})`)
      deleting = deleteKBSource(sourceId, ORG)
      deleting.catch(() => {})
      await untilALockIsAwaited()
    })
    await importing
    await deleting

    expect(await articlesOf(sourceId)).toBe(0)
    expect(await count()).toBe(1)
  })
})
