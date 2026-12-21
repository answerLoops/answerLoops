import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { getTableColumns } from 'drizzle-orm'
import type { PgTable } from 'drizzle-orm/pg-core'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { ensureVectorExtension } from './helpers/pg-vector'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { kbArticles, orgs } from '@/lib/db/schema'
import { countAnswerHashInOrg, findExactDuplicate, findExactDuplicates } from '@/lib/db/queries/kb-duplicates'
import { normalizeForHash } from '@/lib/kb/revision'

/**
 * The duplicate lookup against a real PostgreSQL: the answer is narrowed
 * through the indexed hash, the in-code comparison still decides, and the
 * database whitespace rules can only miss a copy, never invent one.
 */

const url = process.env.TEST_ACTIVITY_DATABASE_URL
const schema = `kbduphash_${randomUUID().replaceAll('-', '')}`
const migration = readFileSync(join(process.cwd(), 'drizzle/0111_kb_answer_hash_index.sql'), 'utf8')

describe.skipIf(!url)('duplicate lookup by answer hash on PostgreSQL', () => {
  let admin: postgres.Sql
  let client: postgres.Sql
  let captured: { query: string; params: unknown[] }[]

  const createTable = async (table: PgTable, name: string) => {
    const columns = Object.values(getTableColumns(table)).map((c) =>
      c.name === 'id' ? 'id serial primary key' : `"${c.name}" ${c.getSQLType()}`
    )
    await client.unsafe(`CREATE TABLE ${name} (${columns.join(', ')})`)
  }

  const db = () =>
    drizzle(client, {
      logger: { logQuery: (query, params) => void captured.push({ query, params }) },
    })

  beforeAll(async () => {
    admin = postgres(url!, { max: 1, onnotice: () => {} })
    await ensureVectorExtension(admin)
    await admin`CREATE SCHEMA ${admin(schema)}`
    client = postgres(url!, {
      prepare: false,
      onnotice: () => {},
      connection: { search_path: `${schema},public,pg_catalog`, statement_timeout: 8_000 },
    })
    await createTable(orgs, 'orgs')
    await createTable(kbArticles, 'kb_articles')
    // Applying the migration twice proves it is safe to re-run.
    await client.unsafe(migration)
    await client.unsafe(migration)
  })

  afterAll(async () => {
    await admin`DROP SCHEMA IF EXISTS ${admin(schema)} CASCADE`
    await client?.end()
    await admin?.end()
  })

  beforeEach(async () => {
    captured = []
    await client`TRUNCATE kb_articles RESTART IDENTITY`
  })

  const add = async (question: string, answer: string, orgId = 1) => {
    const [row] = await client`INSERT INTO kb_articles (org_id, question, answer) VALUES (${orgId}, ${question}, ${answer}) RETURNING id`
    return row.id as number
  }

  it('finds the same heading and body under another page title', async () => {
    const id = await add('Docs › Getting started', 'Install the package.')
    expect(await findExactDuplicate(db(), 1, 'Other › Getting started', 'Install the package.', { sectionHeading: 'Getting started' })).toBe(id)
  })

  it('does not match a different heading over the same body', async () => {
    await add('Docs › Upgrading', 'Install the package.')
    expect(await findExactDuplicate(db(), 1, 'Other › Getting started', 'Install the package.', { sectionHeading: 'Getting started' })).toBeNull()
  })

  it('does not match the same question over a different body', async () => {
    await add('Getting started', 'Something else.')
    expect(await findExactDuplicate(db(), 1, 'Getting started', 'Install the package.')).toBeNull()
  })

  it('stays inside the workspace', async () => {
    await add('Getting started', 'Install the package.', 2)
    expect(await findExactDuplicate(db(), 1, 'Getting started', 'Install the package.')).toBeNull()
  })

  it.each([
    ['CRLF line endings', 'Line one.\r\nLine two.'],
    ['tabs and runs of spaces', 'Line one.\t\t Line   two.'],
    ['leading and trailing whitespace', '  \n Line one. Line two.\n\n '],
  ])('matches the in-code normalisation for %s', async (_label, answer) => {
    const id = await add('q', 'Line one.\nLine two.')
    expect(normalizeForHash(answer)).toBe(normalizeForHash('Line one.\nLine two.'))
    expect(await findExactDuplicate(db(), 1, 'q', answer)).toBe(id)
  })

  it('can miss a copy that differs only by a non-breaking space, but never matches different text', async () => {
    const id = await add('q', 'Line one.\u00a0Line two.')
    const sameText = await findExactDuplicate(db(), 1, 'q', 'Line one. Line two.')
    expect([id, null]).toContain(sameText)
    expect(await findExactDuplicate(db(), 1, 'q', 'Line one.Line two.')).toBeNull()
  })

  it('uses the answer hash index for the lookup', async () => {
    for (let i = 0; i < 50; i++) await add(`q${i}`, `answer ${i}`, 1 + (i % 3))
    await findExactDuplicate(db(), 1, 'q3', 'answer 3')
    const lookup = captured.find((c) => c.query.includes('md5('))!
    expect(lookup).toBeDefined()
    const plan = await client.begin(async (tx) => {
      await tx`SET LOCAL enable_seqscan = off`
      const rows = await tx.unsafe(`EXPLAIN ${lookup.query}`, lookup.params as never[])
      return rows.map((r) => String(r['QUERY PLAN'])).join('\n')
    })
    expect(plan).toContain('idx_kb_articles_org_answer_hash')
  })

  it('looks up a batch in one query, aligned with the input and inside the workspace', async () => {
    const id = await add('Getting started', 'Install the package.')
    await add('Pricing', 'It is free.', 2)
    captured = []
    const result = await findExactDuplicates(db(), 1, [
      { question: 'Getting started', answer: 'Install the package.' },
      { question: 'Brand new', answer: 'Nothing like it.' },
      { question: 'Pricing', answer: 'It is free.' },
    ])
    expect(result).toEqual([id, null, null])
    expect(captured).toHaveLength(1)
  })

  it('applies the section rule per item in a batch', async () => {
    const id = await add('Docs › Getting started', 'Install the package.')
    expect(
      await findExactDuplicates(db(), 1, [
        { question: 'Other › Getting started', answer: 'Install the package.', sectionHeading: 'Getting started' },
        { question: 'Other › Upgrading', answer: 'Install the package.', sectionHeading: 'Upgrading' },
      ])
    ).toEqual([id, null])
  })

  it('returns the lowest id when several articles match one item', async () => {
    const first = await add('q', 'Same body.')
    await add('q', 'Same   body.')
    expect(await findExactDuplicates(db(), 1, [{ question: 'q', answer: 'Same body.' }])).toEqual([first])
  })

  it('does not return articles that share the answer under other questions', async () => {
    for (let i = 0; i < 20; i++) await add(`Question ${i}`, 'One shared body.')
    captured = []
    const result = await findExactDuplicates(db(), 1, [{ question: 'Unrelated question', answer: 'One shared body.' }])
    expect(result).toEqual([null])
    const lookup = captured.find((c) => c.query.includes('unnest('))!
    const rows = await client.unsafe(lookup.query, lookup.params as never[])
    expect(rows.length).toBeLessThanOrEqual(2)
  })

  it('agrees with the single lookup for every kind of item', async () => {
    const full = await add('Getting started', 'Install the package.')
    const section = await add('Docs › Setup', 'Run the installer.')
    const bare = await add('Billing', 'Pay monthly.')
    const spaced = await add('Two   words', 'Odd\t whitespace   body.')
    await add('Docs › Upgrading', 'Install the package.')
    await add('Getting started', 'Other org body.', 2)
    expect(full).toBeGreaterThan(0)
    expect(section).toBeGreaterThan(0)
    expect(bare).toBeGreaterThan(0)
    expect(spaced).toBeGreaterThan(0)
    const items = [
      { question: 'Getting started', answer: 'Install the package.' },
      { question: 'Other › Setup', answer: 'Run the installer.', sectionHeading: 'Setup' },
      { question: 'Other › Billing', answer: 'Pay monthly.', sectionHeading: 'Billing' },
      { question: ' Two \n words ', answer: 'Odd whitespace body.' },
      { question: 'Other › Pricing', answer: 'Run the installer.', sectionHeading: 'Pricing' },
      { question: 'Getting started', answer: 'Other org body.' },
      { question: 'Brand new', answer: 'Nothing like it.' },
      { question: 'Getting started', answer: 'Not the stored body.' },
    ]
    const batch = await findExactDuplicates(db(), 1, items)
    const single = []
    for (const i of items) {
      single.push(await findExactDuplicate(db(), 1, i.question, i.answer, i.sectionHeading === undefined ? undefined : { sectionHeading: i.sectionHeading }))
    }
    expect(batch).toEqual(single)
    expect(batch.filter((r) => r !== null).length).toBeGreaterThanOrEqual(3)
  })

  it('counts stored copies of each answer in the workspace', async () => {
    await add('a', 'Stored twice.')
    await add('b', 'Stored  twice.')
    await add('c', 'Stored twice.', 2)
    expect(await countAnswerHashInOrg(db(), 1, ['Stored twice.', 'Not stored.'])).toEqual([2, 0])
  })

  it('returns nothing and runs no query for empty input', async () => {
    expect(await findExactDuplicates(db(), 1, [])).toEqual([])
    expect(await countAnswerHashInOrg(db(), 1, [])).toEqual([])
    expect(captured).toHaveLength(0)
  })

  it('returns aligned results for more items than one query carries', async () => {
    const id = await add('q1000', 'answer 1000')
    const items = Array.from({ length: 1001 }, (_v, i) => ({ question: `q${i}`, answer: `answer ${i}` }))
    const result = await findExactDuplicates(db(), 1, items)
    expect(result).toHaveLength(1001)
    expect(result[1000]).toBe(id)
    expect(result.filter((r) => r !== null)).toHaveLength(1)
    const counts = await countAnswerHashInOrg(db(), 1, items.map((i) => i.answer))
    expect(counts).toHaveLength(1001)
    expect(counts[1000]).toBe(1)
    expect(counts.reduce((a, b) => a + b, 0)).toBe(1)
  })

  it('accepts an open transaction', async () => {
    const id = await add('q', 'In a transaction.')
    const result = await db().transaction((tx) => findExactDuplicates(tx, 1, [{ question: 'q', answer: 'In a transaction.' }]))
    expect(result).toEqual([id])
  })

  it('uses the answer hash index for the batch lookup', async () => {
    for (let i = 0; i < 50; i++) await add(`q${i}`, `answer ${i}`, 1 + (i % 3))
    await findExactDuplicates(db(), 1, [{ question: 'q3', answer: 'answer 3' }])
    const lookup = captured.find((c) => c.query.includes('unnest('))!
    expect(lookup).toBeDefined()
    const plan = await client.begin(async (tx) => {
      await tx`SET LOCAL enable_seqscan = off`
      const rows = await tx.unsafe(`EXPLAIN ${lookup.query}`, lookup.params as never[])
      return rows.map((r) => String(r['QUERY PLAN'])).join('\n')
    })
    expect(plan).toContain('idx_kb_articles_org_answer_hash')
  })
})
