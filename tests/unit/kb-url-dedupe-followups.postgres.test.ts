import { randomUUID } from 'node:crypto'
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { runMigrations } from '@/lib/db/migrate'
import { retireUrlDedupeArchives } from '@/lib/db/queries/kb-archive-retention'
import { hardPurgeOrg } from '@/lib/db/queries/orgs'
import { createOwnDatabase, type OwnDatabase } from './helpers/pg-own-database'

const h = vi.hoisted(() => ({ getDb: vi.fn() }))
vi.mock('@/lib/db/drizzle', () => h)

const url = process.env.TEST_ACTIVITY_DATABASE_URL
const migration = '0120_kb_url_source_dedupe.sql'
const address = 'https://docs.example.org/setup'

describe.skipIf(!url)('URL source cleanup follow-ups on PostgreSQL', () => {
  let own: OwnDatabase
  let sql: postgres.Sql
  let root: string
  let cwd: ReturnType<typeof vi.spyOn>
  let org: number
  let otherOrg: number
  let survivor: number
  let removed: number
  let aligned: number
  let unpublishedOnItsOwn: number
  let agreeingSurvivor: number
  let handUnpublished: number

  beforeAll(async () => {
    own = await createOwnDatabase(url!, `kb_dedupe_after_${randomUUID().replaceAll('-', '')}`)
    sql = postgres(own.url, { prepare: false, onnotice: () => {} })
    root = mkdtempSync(path.join(tmpdir(), 'kb-dedupe-after-'))
    const migrations = path.join(root, 'drizzle')
    const original = path.resolve('drizzle')
    mkdirSync(migrations)
    for (const file of readdirSync(original).filter((file) => file.endsWith('.sql') && file < migration)) {
      copyFileSync(path.join(original, file), path.join(migrations, file))
    }
    cwd = vi.spyOn(process, 'cwd').mockReturnValue(root)
    h.getDb.mockReturnValue(drizzle(sql))
    await runMigrations()

    const orgs = await sql<{ id: number }[]>`INSERT INTO orgs (name) VALUES ('Owner'), ('Other') RETURNING id`
    org = orgs[0].id
    otherOrg = orgs[1].id
    // The oldest source is unpublished; its newer duplicate is published.
    const sources = await sql<{ id: number }[]>`
      INSERT INTO kb_sources (org_id, filename, file_type, size_bytes, published) VALUES
        (${org}, ${address}, 'url', 1, 0),
        (${org}, ${address}, 'url', 1, 1),
        (${otherOrg}, ${address}, 'url', 1, 1),
        (${otherOrg}, ${address}, 'url', 1, 1)
      RETURNING id
    `
    survivor = sources[0].id
    removed = sources[1].id
    const insert = async (source: number, question: string, published: number, orgId = org) => {
      const [row] = await sql<{ id: number }[]>`
        INSERT INTO kb_articles (org_id, source_id, question, answer, embedding, model, published)
        VALUES (${orgId}, ${source}, ${question}, 'Open settings', '[]', 'text-embedding-3-small', ${published})
        RETURNING id
      `
      return row.id
    }
    aligned = await insert(removed, 'Published on the removed source', 1)
    unpublishedOnItsOwn = await insert(removed, 'Unpublished by hand', 0)
    agreeingSurvivor = sources[2].id
    // Both sources are published, so this article's own unpublished state is kept.
    handUnpublished = await insert(sources[3].id, 'Unpublished by hand elsewhere', 0, otherOrg)
    copyFileSync(path.join(original, migration), path.join(migrations, migration))
    await runMigrations()
  }, 120_000)

  afterAll(async () => {
    try {
      cwd?.mockRestore()
      await sql?.end({ timeout: 5 })
    } finally {
      try {
        await own?.drop()
      } finally {
        if (root) rmSync(root, { recursive: true, force: true })
      }
    }
  })

  it('gives articles from a source that disagreed on publishing the surviving source\'s setting', async () => {
    const rows = await sql`SELECT id, source_id, published FROM kb_articles WHERE org_id = ${org} ORDER BY id`
    expect(rows).toEqual([
      { id: aligned, source_id: survivor, published: 0 },
      { id: unpublishedOnItsOwn, source_id: survivor, published: 0 },
    ])
  })

  it('leaves an article unpublished on its own alone when the sources agree', async () => {
    expect(await sql`SELECT id, source_id, published FROM kb_articles WHERE org_id = ${otherOrg}`)
      .toEqual([{ id: handUnpublished, source_id: agreeingSurvivor, published: 0 }])
  })

  it('keeps the archives inside their window and drops them after it', async () => {
    h.getDb.mockReturnValue(drizzle(sql))
    await expect(retireUrlDedupeArchives()).resolves.toBe(false)
    expect(await sql`SELECT to_regclass('kb_articles_dedupe_0120') AS t`).toEqual([{ t: 'kb_articles_dedupe_0120' }])

    await sql`UPDATE __custom_migrations SET applied_at = now() - interval '29 days' WHERE filename = ${migration}`
    await expect(retireUrlDedupeArchives()).resolves.toBe(false)

    await sql`UPDATE __custom_migrations SET applied_at = now() - interval '31 days' WHERE filename = ${migration}`
    await expect(retireUrlDedupeArchives()).resolves.toBe(true)
    expect(await sql`
      SELECT to_regclass('kb_articles_dedupe_0120') AS articles, to_regclass('kb_sources_dedupe_0120') AS sources
    `).toEqual([{ articles: null, sources: null }])
    // Nothing left to drop, and a second pass says so.
    await expect(retireUrlDedupeArchives()).resolves.toBe(false)
  })

  it('still purges a workspace after the archives are gone', async () => {
    // The assertions above use the historical schema. The current purge also
    // removes tables added by later migrations, so bring the schema up to date.
    cwd.mockRestore()
    await runMigrations()
    await expect(hardPurgeOrg(otherOrg)).resolves.not.toThrow()
    expect(await sql`SELECT id FROM orgs WHERE id = ${otherOrg}`).toEqual([])
  })
})
