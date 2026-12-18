import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { getTableConfig, PgDialect, PgTable } from 'drizzle-orm/pg-core'
import { is, SQL, sql } from 'drizzle-orm'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import * as tables from '@/lib/db/schema'
import { createOwnDatabase, type OwnDatabase } from './helpers/pg-own-database'

const h = vi.hoisted(() => ({ getDb: vi.fn() }))
vi.mock('@/lib/db/drizzle', () => ({ getDb: h.getDb }))

/**
 * Lock order for the two article writers that also touch review items:
 * approving a review item, and purging a workspace. Both take the workspace's
 * article lock (lockArticleCounter) before any other row, like every other
 * article write.
 *
 * Each test has an open transaction that holds the article lock and then
 * updates the review item. If the writer under test had taken a lock on that
 * item first, it would wait for the article lock while the open transaction
 * waits for the item, and PostgreSQL would cancel one of them. With the lock
 * first, the writer simply waits, then runs once the open transaction commits.
 *
 * The file has a database of its own: advisory locks are shared by a whole
 * database, not a schema, and other test files take the article lock for
 * workspace 1 at the same time. Every table in the Drizzle schema is created
 * there, with its columns' NOT NULL and database defaults and its foreign
 * keys, and the article count migration (0116) applied as written. Indexes
 * other than primary keys and unique constraints are left out.
 */

const url = process.env.TEST_ACTIVITY_DATABASE_URL
const schema = `kblockord_${randomUUID().replaceAll('-', '')}`
const migration = fs
  .readFileSync(path.resolve('drizzle', '0116_kb_org_article_counts.sql'), 'utf8')
  .split('--> statement-breakpoint')
  .filter((part) => part.trim())

const allTables: PgTable[] = (Object.values(tables) as unknown[]).filter((t): t is PgTable => is(t, PgTable))
const dialect = new PgDialect()

/**
 * A column's database default as SQL, or null when it has none. Defaults set
 * only in JavaScript ($defaultFn) are not database defaults and are left out.
 */
function defaultSql(c: ReturnType<typeof getTableConfig>['columns'][number]): string | null {
  if (!c.hasDefault || c.default === undefined) return null
  const value: unknown = c.default
  if (is(value, SQL)) return dialect.sqlToQuery(value).sql
  if (typeof value === 'number' || typeof value === 'bigint') return String(value)
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  return `'${text.replaceAll("'", "''")}'`
}

// Columns as the schema defines them, with their NOT NULL and database
// defaults, so a row written here gets the same values it would in production.
function createTableSql(table: PgTable): string {
  const config = getTableConfig(table)
  const columns = config.columns.map((c) => {
    if (c.name === 'id' && c.getSQLType() === 'serial') return '"id" serial'
    const type = c.getSQLType().startsWith('vector') ? 'text' : c.getSQLType()
    const parts = [`"${c.name}" ${type}`]
    if (c.notNull) parts.push('NOT NULL')
    const fallback = defaultSql(c)
    if (fallback !== null) parts.push(`DEFAULT ${fallback}`)
    if (c.isUnique) parts.push('UNIQUE')
    return parts.join(' ')
  })
  const pkColumns = config.columns.filter((c) => c.primary).map((c) => `"${c.name}"`)
  const constraints = [
    ...(pkColumns.length ? [`PRIMARY KEY (${pkColumns.join(', ')})`] : []),
    ...config.primaryKeys.map((pk) => `PRIMARY KEY (${pk.columns.map((c) => `"${c.name}"`).join(', ')})`),
    ...config.uniqueConstraints.map((u) => `UNIQUE (${u.columns.map((c) => `"${c.name}"`).join(', ')})`),
  ]
  return `CREATE TABLE "${config.name}" (${[...columns, ...constraints].join(', ')})`
}

function foreignKeySql(table: PgTable): string[] {
  const config = getTableConfig(table)
  return config.foreignKeys.map((fk) => {
    const ref = fk.reference()
    const onDelete = fk.onDelete ? ` ON DELETE ${fk.onDelete}` : ''
    return (
      `ALTER TABLE "${config.name}" ADD FOREIGN KEY (${ref.columns.map((c) => `"${c.name}"`).join(', ')}) ` +
      `REFERENCES "${getTableConfig(ref.foreignTable).name}" (${ref.foreignColumns.map((c) => `"${c.name}"`).join(', ')})${onDelete}`
    )
  })
}

const ORG = 1

describe.skipIf(!url)('article lock order on PostgreSQL', () => {
  let own: OwnDatabase
  let admin: postgres.Sql
  let client: postgres.Sql
  let reviewId: number

  // Resolves once one of this file's sessions is waiting on a lock, so the next
  // step runs while the writer under test is parked. Gives up after about 2.5s,
  // well inside the test timeout.
  const untilALockIsAwaited = async () => {
    for (let i = 0; i < 100; i++) {
      const [row] = await admin`SELECT count(*)::int AS n FROM pg_locks l
        JOIN pg_stat_activity a ON a.pid = l.pid
        WHERE NOT l.granted AND a.application_name = ${schema}`
      if (row.n > 0) return
      await new Promise((r) => setTimeout(r, 25))
    }
    throw new Error('no session started waiting on a lock')
  }

  /**
   * Holds the article lock, starts `writer`, waits until it is parked, then
   * updates the review item (the step that deadlocks a writer which already
   * holds a lock on that item) and commits.
   */
  async function holdLockWhile(writer: () => Promise<unknown>) {
    const { lockArticleCounter } = await import('@/lib/db/queries/kb-article-cap')
    let running: Promise<unknown> | undefined
    const holder = h.getDb().transaction(async (tx: Parameters<typeof lockArticleCounter>[0]) => {
      await lockArticleCounter(tx, ORG)
      running = writer()
      running.catch(() => {})
      await untilALockIsAwaited()
      await tx.execute(sql`UPDATE kb_review_items SET occurrences = occurrences + 1 WHERE id = ${reviewId}`)
    })
    const [held, ran] = await Promise.allSettled([holder, holder.then(() => running, () => running)])
    return { held, ran }
  }

  // The writer's own failure is reported first: a writer that throws before it
  // waits on any lock also makes the holder give up waiting for it, and that
  // generic message would otherwise hide the writer's real error.
  const expectBothFinished = (outcome: { held: PromiseSettledResult<unknown>; ran: PromiseSettledResult<unknown> }) => {
    const reasons = [outcome.ran, outcome.held]
      .filter((r): r is PromiseRejectedResult => r.status === 'rejected')
      .map((r) => r.reason)
    expect(reasons).toEqual([])
  }

  beforeAll(async () => {
    own = await createOwnDatabase(url!, schema)
    admin = postgres(own.url, { max: 1, onnotice: () => {} })
    await admin`CREATE SCHEMA ${admin(schema)}`
    client = postgres(own.url, {
      max: 4,
      prepare: false,
      onnotice: () => {},
      connection: { search_path: `${schema},pg_catalog`, statement_timeout: 15_000, application_name: schema },
    })
    h.getDb.mockReturnValue(drizzle(client))
    for (const t of allTables) await client.unsafe(createTableSql(t))
    for (const t of allTables) for (const stmt of foreignKeySql(t)) await client.unsafe(stmt)
    for (const statement of migration) await client.unsafe(statement)
  })

  afterAll(async () => {
    try {
      await client?.end()
      await admin?.end()
    } finally {
      await own?.drop()
    }
  })

  beforeEach(async () => {
    const names = allTables.map((t) => `"${getTableConfig(t).name}"`).join(', ')
    await client.unsafe(`TRUNCATE ${names} RESTART IDENTITY CASCADE`)
    await client`INSERT INTO users (id, email) VALUES (5, 'reviewer@example.com')`
    await client`INSERT INTO orgs (id, name) VALUES (${ORG}, 'Acme')`
    await client`INSERT INTO kb_articles (org_id, question, answer, embedding, model) VALUES (${ORG}, 'existing', 'a', '[]', 'm')`
    const [r] = await client`INSERT INTO kb_review_items (org_id, source, question, answer, status)
      VALUES (${ORG}, 'ticket', 'q?', 'a', 'pending') RETURNING id`
    reviewId = r.id
  })

  it('approveReviewItem takes the article lock before claiming the item', async () => {
    const { approveReviewItem } = await import('@/lib/db/queries/kb-review')

    const outcome = await holdLockWhile(() =>
      approveReviewItem(
        { id: reviewId, question: 'q?', answer: 'a', embedding: [0.1, 0.2], model: 'm', reviewedBy: 5, cap: 100 },
        ORG
      )
    )

    expectBothFinished(outcome)
    expect(outcome.ran).toMatchObject({ status: 'fulfilled', value: { ok: true } })
    const [item] = await client`SELECT status, article_id FROM kb_review_items WHERE id = ${reviewId}`
    expect(item.status).toBe('approved')
    expect(item.article_id).not.toBeNull()
    const [counter] = await client`SELECT n FROM kb_org_article_counts WHERE org_id = ${ORG}`
    expect(counter.n).toBe(2)
  }, 20_000)

  it('purging a workspace takes the article lock before deleting any article-related row', async () => {
    const { hardPurgeOrg } = await import('@/lib/db/queries/orgs')

    const outcome = await holdLockWhile(() => hardPurgeOrg(ORG))

    expectBothFinished(outcome)
    expect(await client`SELECT id FROM orgs WHERE id = ${ORG}`).toEqual([])
    expect(await client`SELECT id FROM kb_articles`).toEqual([])
    expect(await client`SELECT id FROM kb_review_items`).toEqual([])
    expect(await client`SELECT n FROM kb_org_article_counts`).toEqual([])
  }, 20_000)
})
