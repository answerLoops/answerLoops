import { randomUUID } from 'node:crypto'
import { getTableColumns } from 'drizzle-orm'
import type { PgTable } from 'drizzle-orm/pg-core'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { ensureVectorExtension } from './helpers/pg-vector'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { kbArticles, kbSources, orgs } from '@/lib/db/schema'

/**
 * The source-links lookup against a real PostgreSQL (#668): only published,
 * current articles imported from an https web page get a link, in the order
 * the answer used them, one per page, at most three, and never through a
 * source that belongs to another workspace.
 */

const h = vi.hoisted(() => ({ getDb: vi.fn() }))
vi.mock('@/lib/db/drizzle', () => ({ getDb: h.getDb }))
vi.mock('@/lib/billing/entitlements-server', () => ({ orgHasFeature: async () => true }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))

const url = process.env.TEST_ACTIVITY_DATABASE_URL
const schema = `srclinks_${randomUUID().replaceAll('-', '')}`

describe.skipIf(!url)('source links on PostgreSQL', () => {
  let admin: postgres.Sql
  let client: postgres.Sql
  const ids: Record<string, number> = {}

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
      connection: { search_path: `${schema},public,pg_catalog`, statement_timeout: 8_000 },
    })
    h.getDb.mockReturnValue(drizzle(client))
    await createTable(orgs, 'orgs')
    await createTable(kbSources, 'kb_sources')
    await createTable(kbArticles, 'kb_articles')

    const source = async (orgId: number, filename: string, fileType: string) =>
      (await client`INSERT INTO kb_sources (org_id, filename, file_type) VALUES (${orgId}, ${filename}, ${fileType}) RETURNING id`)[0].id as number
    const article = async (key: string, orgId: number, sourceId: number | null, extra: { published?: number; review?: string } = {}) => {
      const [row] = await client`
        INSERT INTO kb_articles (org_id, question, answer, source_id, published, review_state)
        VALUES (${orgId}, ${`Title ${key}`}, 'Body', ${sourceId}, ${extra.published ?? 1}, ${extra.review ?? 'current'})
        RETURNING id`
      ids[key] = row.id as number
    }

    const pricing = await source(1, 'https://docs.acme.test/pricing', 'url')
    const setup = await source(1, 'https://docs.acme.test/setup', 'url')
    const faq = await source(1, 'https://docs.acme.test/faq', 'url')
    const extra = await source(1, 'https://docs.acme.test/extra', 'url')
    const plain = await source(1, 'http://docs.acme.test/plain', 'url')
    const pdf = await source(1, 'guide.pdf', 'pdf')
    const otherOrg = await source(2, 'https://other.test/secret', 'url')

    await article('pricingA', 1, pricing)
    await article('pricingB', 1, pricing)
    await article('setup', 1, setup)
    await article('faq', 1, faq)
    await article('extra', 1, extra)
    await article('draft', 1, setup, { published: 0 })
    await article('superseded', 1, faq, { review: 'superseded' })
    await article('plain', 1, plain)
    await article('pdf', 1, pdf)
    await article('handwritten', 1, null)
    // An article that points at a source id belonging to another workspace.
    await article('crossOrg', 1, otherOrg)
    await article('theirs', 2, otherOrg)
  })

  afterAll(async () => {
    await client?.end()
    await admin?.unsafe(`DROP SCHEMA IF EXISTS ${schema} CASCADE`)
    await admin?.end()
  })

  it('links web-page articles in the order the answer used them, one per page, at most three', async () => {
    const { findSourceLinks } = await import('@/lib/widget/source-links')
    const links = await findSourceLinks(1, [ids.setup, ids.pricingA, ids.pricingB, ids.faq, ids.extra])
    expect(links).toEqual([
      { title: 'Title setup', url: 'https://docs.acme.test/setup' },
      { title: 'Title pricingA', url: 'https://docs.acme.test/pricing' },
      { title: 'Title faq', url: 'https://docs.acme.test/faq' },
    ])
  })

  it('leaves out unpublished, superseded, non-https, uploaded and hand-written articles', async () => {
    const { findSourceLinks } = await import('@/lib/widget/source-links')
    const links = await findSourceLinks(1, [ids.draft, ids.superseded, ids.plain, ids.pdf, ids.handwritten])
    expect(links).toEqual([])
  })

  it('never links through another workspace, by its source or by its article id', async () => {
    const { findSourceLinks } = await import('@/lib/widget/source-links')
    expect(await findSourceLinks(1, [ids.crossOrg])).toEqual([])
    expect(await findSourceLinks(1, [ids.theirs])).toEqual([])
    expect(await findSourceLinks(2, [ids.theirs])).toEqual([{ title: 'Title theirs', url: 'https://other.test/secret' }])
  })
})
