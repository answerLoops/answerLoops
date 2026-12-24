import { randomUUID } from 'node:crypto'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import * as schema from '@/lib/db/schema'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { runMigrations } from '@/lib/db/migrate'
import { createOwnDatabase, type OwnDatabase } from './helpers/pg-own-database'

const h = vi.hoisted(() => ({
  getDb: vi.fn(),
  scrapeUrl: vi.fn(),
  embedTexts: vi.fn(),
  lookup: vi.fn(),
  cap: vi.fn(),
}))
vi.mock('@/lib/db/drizzle', () => ({ getDb: h.getDb }))
vi.mock('node:dns/promises', () => ({ lookup: h.lookup }))
vi.mock('@mendable/firecrawl-js', () => ({
  SdkError: class SdkError extends Error {},
  default: class {
    scrapeUrl = h.scrapeUrl
  },
}))
vi.mock('@/lib/mock-mode', () => ({ MOCK_EXTERNALS: false }))
vi.mock('@/lib/ai/embed', () => ({
  embedTexts: h.embedTexts,
  embedTextWithModel: vi.fn(),
  assertEmbeddingAvailable: vi.fn(async () => undefined),
}))
vi.mock('@/lib/kb/limits', () => ({ articleCapForOrg: h.cap }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

import { ingestUrl, IngestLimitError } from '@/lib/ingest/url'
import { createArticlesFromSourceWithinCap } from '@/lib/db/queries/kb-article-cap'
import { insertUrlSource } from '@/lib/db/queries/kb-sources'

const url = process.env.TEST_ACTIVITY_DATABASE_URL
const vector = (seed = 0.01) => Array.from({ length: 1536 }, () => seed)
const section = (n: number) => `## Section ${n}\n\n${`word${n} `.repeat(30).trim()}`
const pageOf = (sections: number) => ({ markdown: Array.from({ length: sections }, (_, i) => section(i)).join('\n\n'), metadata: { title: 'T' } })

describe.skipIf(!url)('a single page is imported whole or not at all, on PostgreSQL', () => {
  let own: OwnDatabase
  let sql: postgres.Sql
  let other: postgres.Sql
  let org: number
  let n = 0

  const articles = async (orgId = org) => (await sql`SELECT id FROM kb_articles WHERE org_id = ${orgId}`).length
  const sources = async (orgId = org) => (await sql`SELECT id FROM kb_sources WHERE org_id = ${orgId}`).length
  const usage = async () => (await sql`SELECT pages FROM kb_scrape_usage WHERE org_id = ${org}`).reduce((a, r) => a + Number(r.pages), 0)
  const address = () => `https://docs.example.com/page-${++n}`

  beforeAll(async () => {
    own = await createOwnDatabase(url!, `kb_atomic_${randomUUID().replaceAll('-', '')}`)
    const config = { max: 1, prepare: false, onnotice: () => {}, connection: { lock_timeout: 10_000, statement_timeout: 20_000 } }
    sql = postgres(own.url, config)
    other = postgres(own.url, config)
    h.getDb.mockReturnValue(drizzle(sql))
    await runMigrations()
  }, 120_000)

  afterAll(async () => {
    try {
      await Promise.all([sql?.end({ timeout: 5 }), other?.end({ timeout: 5 })])
    } finally {
      await own?.drop()
    }
  })

  beforeEach(async () => {
    process.env.FIRECRAWL_API_KEY = 'test'
    h.getDb.mockReset().mockReturnValue(drizzle(sql))
    h.lookup.mockResolvedValue([{ address: '93.184.216.34', family: 4 }])
    h.cap.mockResolvedValue(1000)
    h.embedTexts.mockImplementation(async (texts: string[]) => ({ embeddings: texts.map(() => vector()), tokens: 0, model: 'model-a' }))
    h.scrapeUrl.mockReset()
    await sql`DELETE FROM kb_articles`
    await sql`DELETE FROM kb_sources`
    await sql`DELETE FROM kb_scrape_usage`
    await sql`DELETE FROM orgs`
    const [row] = await sql<{ id: number }[]>`INSERT INTO orgs (name) VALUES ('Atomic workspace') RETURNING id`
    org = row.id
  })

  afterEach(() => {
    delete process.env.KB_SITE_IMPORT_DAILY_PAGES
  })

  it('adds the source, every article and the chunk count together', async () => {
    const address1 = address()
    h.scrapeUrl.mockResolvedValue(pageOf(3))
    await expect(ingestUrl(address1, org)).resolves.toMatchObject({ created: 3 })
    expect(await articles()).toBe(3)
    expect(await sql`SELECT chunk_count FROM kb_sources WHERE org_id = ${org}`).toEqual([{ chunk_count: 3 }])
    expect(await sql`SELECT count(*)::int AS n FROM kb_article_events WHERE org_id = ${org} AND type = 'created'`).toEqual([{ n: 3 }])
    expect(await sql`SELECT n FROM kb_org_article_counts WHERE org_id = ${org}`).toEqual([{ n: 3 }])
  })

  it('writes no source and no articles when embedding fails', async () => {
    h.scrapeUrl.mockResolvedValue(pageOf(3))
    h.embedTexts.mockRejectedValue(new Error('embedding backend down'))
    await expect(ingestUrl(address(), org)).rejects.toThrow('embedding backend down')
    expect(await sources()).toBe(0)
    expect(await articles()).toBe(0)
  })

  it('writes nothing when the page would take the workspace over its limit', async () => {
    h.cap.mockResolvedValue(5)
    const [{ id: sourceId }] = await sql<{ id: number }[]>`INSERT INTO kb_sources (org_id, filename, file_type, size_bytes) VALUES (${org}, 'seed', 'file', 1) RETURNING id`
    for (let i = 0; i < 3; i++) {
      await sql`INSERT INTO kb_articles (org_id, question, answer, source_id, embedding, model) VALUES (${org}, ${`seed ${i}`}, ${`seed answer ${i}`}, ${sourceId}, '[]', 'model-a')`
    }
    h.scrapeUrl.mockResolvedValue(pageOf(4))
    // The importer trims the page to what fits, so ask the insert directly too.
    const result = await drizzle(sql).transaction(async (tx) =>
      createArticlesFromSourceWithinCap(
        tx,
        Array.from({ length: 4 }, (_, i) => ({ question: `q${i}`, answer: `a${i}`, embedding: vector(), model: 'model-a' })),
        org,
        sourceId,
        5,
      ),
    )
    expect(result).toEqual({ overCap: true })
    expect(await articles()).toBe(3)
  })

  it('leaves out sections already stored and repeated within the batch', async () => {
    const [{ id: sourceId }] = await sql<{ id: number }[]>`INSERT INTO kb_sources (org_id, filename, file_type, size_bytes) VALUES (${org}, 'seed', 'file', 1) RETURNING id`
    await sql`INSERT INTO kb_articles (org_id, question, answer, source_id, embedding, model) VALUES (${org}, 'Stored', 'stored answer', ${sourceId}, '[]', 'model-a')`
    const row = (q: string, a: string) => ({ question: q, answer: a, embedding: vector(), model: 'model-a' })
    const result = await drizzle(sql).transaction(async (tx) =>
      createArticlesFromSourceWithinCap(tx, [row('Stored', 'stored answer'), row('New', 'new answer'), row('New', 'new answer')], org, sourceId, 100),
    )
    expect(result).toEqual({ created: 1, duplicates: 2 })
    expect(await articles()).toBe(2)
  })

  it('stores a section held for review unpublished and out of search', async () => {
    const [{ id: sourceId }] = await sql<{ id: number }[]>`INSERT INTO kb_sources (org_id, filename, file_type, size_bytes) VALUES (${org}, 'seed', 'file', 1) RETURNING id`
    await drizzle(sql).transaction(async (tx) =>
      createArticlesFromSourceWithinCap(
        tx,
        [
          { question: 'Held', answer: 'held answer', embedding: vector(), model: 'model-a', heldForReview: true },
          { question: 'Fine', answer: 'fine answer', embedding: vector(), model: 'model-a' },
        ],
        org,
        sourceId,
        100,
      ),
    )
    expect(await sql`SELECT question, published, review_state FROM kb_articles WHERE org_id = ${org} ORDER BY question`).toEqual([
      { question: 'Fine', published: 1, review_state: 'current' },
      { question: 'Held', published: 0, review_state: 'needs_review' },
    ])
    expect(await sql`SELECT type FROM kb_article_events e JOIN kb_articles a ON a.id = e.article_id WHERE a.question = 'Held' ORDER BY e.id`).toEqual([
      { type: 'created' },
      { type: 'auto_flagged_for_review' },
    ])
  })

  it('creates one source when two imports of the same address run at once', async () => {
    const filename = address()
    const first = drizzle(sql, { schema })
    const second = drizzle(other, { schema })
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const a = first.transaction(async (tx) => {
      const result = await insertUrlSource(tx, { orgId: org, filename, sizeBytes: 10 })
      await gate
      return result
    })
    await new Promise((resolve) => setTimeout(resolve, 150))
    const b = second.transaction((tx) => insertUrlSource(tx, { orgId: org, filename, sizeBytes: 10 }))
    await new Promise((resolve) => setTimeout(resolve, 150))
    release()
    const [one, two] = await Promise.all([a, b])
    expect([one.created, two.created].sort()).toEqual([false, true])
    expect(one.id).toBe(two.id)
    expect(await sources()).toBe(1)
  })

  it('writes nothing with the old model when the workspace switched models in between', async () => {
    await sql`UPDATE orgs SET embedding_model_in_use = 'model-b' WHERE id = ${org}`
    h.scrapeUrl.mockResolvedValue(pageOf(2))
    // The first embed returns the old model; the page is embedded again with the new one.
    h.embedTexts
      .mockImplementationOnce(async (texts: string[]) => ({ embeddings: texts.map(() => vector()), tokens: 0, model: 'model-a' }))
      .mockImplementation(async (texts: string[]) => ({ embeddings: texts.map(() => vector()), tokens: 0, model: 'model-b' }))
    await expect(ingestUrl(address(), org)).resolves.toMatchObject({ created: 2 })
    expect(await sql`SELECT DISTINCT model FROM kb_articles WHERE org_id = ${org}`).toEqual([{ model: 'model-b' }])
  })

  it('counts the page against the day even when the scrape fails', async () => {
    h.scrapeUrl.mockRejectedValue(new Error('scrape failed'))
    await expect(ingestUrl(address(), org)).rejects.toThrow('scrape failed')
    expect(await usage()).toBeGreaterThanOrEqual(1)
    expect(await sources()).toBe(0)
  })

  it('refuses without scraping once the day is used up', async () => {
    process.env.KB_SITE_IMPORT_DAILY_PAGES = '1'
    h.scrapeUrl.mockResolvedValue(pageOf(1))
    await expect(ingestUrl(address(), org)).resolves.toMatchObject({ created: 1 })
    h.scrapeUrl.mockClear()
    const refused = ingestUrl(address(), org)
    await expect(refused).rejects.toBeInstanceOf(IngestLimitError)
    await expect(refused).rejects.toThrow("Today's import limit is reached. Try again tomorrow.")
    expect(h.scrapeUrl).not.toHaveBeenCalled()
  })
})
