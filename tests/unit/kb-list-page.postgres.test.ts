import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { ReviewFilter } from '@/lib/kb/review-state'
import { ensureTrigramExtension } from './helpers/pg-vector'

const h = vi.hoisted(() => ({ getDb: vi.fn() }))
vi.mock('@/lib/db/drizzle', () => ({ getDb: h.getDb }))

// The article list sorts on a timestamp column that a trigger keeps in step with
// updated_at. That is database behaviour, so it is checked on real PostgreSQL
// against a cut-down table with the migration applied as written.

const url = process.env.TEST_ACTIVITY_DATABASE_URL
const schema = `kblist_${randomUUID().replaceAll('-', '')}`

describe.skipIf(!url)('knowledge base list paging on PostgreSQL', () => {
  let admin: postgres.Sql
  let client: postgres.Sql

  beforeAll(async () => {
    admin = postgres(url!, { max: 1, onnotice: () => {} })
    await admin`CREATE SCHEMA ${admin(schema)}`
    client = postgres(url!, {
      max: 2,
      prepare: false,
      onnotice: () => {},
      connection: { search_path: `${schema},public,pg_catalog`, lock_timeout: 5_000, statement_timeout: 8_000 },
    })
    await client`CREATE TABLE kb_articles (
      id serial primary key, org_id int not null default 1, question text not null default 'q',
      answer text not null default 'a', updated_at text not null default now(),
      created_at text not null default now()
    )`
  })

  afterAll(async () => {
    await client?.end()
    if (admin) {
      await admin`DROP SCHEMA IF EXISTS ${admin(schema)} CASCADE`
      await admin.end()
    }
  })

  describe('migration 0114', () => {
    const sqlFile = () => readFile('drizzle/0114_kb_articles_sort_at.sql', 'utf8')
    const sortAt = async (id: number) => {
      const [row] = await client<{ at: Date | null }[]>`SELECT sort_at AS at FROM kb_articles WHERE id = ${id}`
      return row.at?.toISOString() ?? null
    }

    it('applies twice, fills sort_at from either timestamp format, and follows updated_at only', async () => {
      const [before] = await client<{ id: number }[]>`INSERT INTO kb_articles (updated_at) VALUES ('2026-01-01 00:00:00+00') RETURNING id`
      const migration = await sqlFile()
      await client.unsafe(migration)
      await client.unsafe(migration)
      // The sort index is built by its own file, after the column and trigger.
      const indexes0117 = await readFile('drizzle/0117_kb_articles_sort_at_indexes.sql', 'utf8')
      await client.unsafe(indexes0117)
      await client.unsafe(indexes0117)

      // Rows from before the migration stay empty; the list index sorts them as oldest.
      expect(await sortAt(before.id)).toBeNull()

      const [spaced] = await client<{ id: number }[]>`INSERT INTO kb_articles (updated_at) VALUES ('2026-12-14 10:00:00+00') RETURNING id`
      const [iso] = await client<{ id: number }[]>`INSERT INTO kb_articles (updated_at) VALUES ('2026-12-14T11:00:00Z') RETURNING id`
      expect(await sortAt(spaced.id)).toBe('2026-12-14T10:00:00.000Z')
      expect(await sortAt(iso.id)).toBe('2026-12-14T11:00:00.000Z')

      await client`UPDATE kb_articles SET updated_at = '2026-12-15T09:30:00Z' WHERE id = ${spaced.id}`
      expect(await sortAt(spaced.id)).toBe('2026-12-15T09:30:00.000Z')

      await client`UPDATE kb_articles SET answer = 'changed' WHERE id = ${spaced.id}`
      expect(await sortAt(spaced.id)).toBe('2026-12-15T09:30:00.000Z')

      const indexes = await client<{ indexname: string }[]>`SELECT indexname FROM pg_indexes WHERE schemaname = ${schema} AND tablename = 'kb_articles'`
      expect(indexes.map((i) => i.indexname)).toContain('idx_kb_articles_org_sort')
    })
  })

  describe('the sort_at rule (kb_article_sort_at)', () => {
    const sortAt = async (id: number) => {
      const [row] = await client<{ at: Date | null }[]>`SELECT sort_at AS at FROM kb_articles WHERE id = ${id}`
      return row.at?.toISOString() ?? null
    }

    it('never fails a write: an unreadable updated_at falls back to created_at, then to 1970-01-01', async () => {
      const [a] = await client<{ id: number }[]>`INSERT INTO kb_articles (updated_at, created_at) VALUES ('not a date', '2026-03-01T00:00:00Z') RETURNING id`
      const [b] = await client<{ id: number }[]>`INSERT INTO kb_articles (updated_at, created_at) VALUES ('2026-02-30T00:00:00Z', 'also not a date') RETURNING id`
      expect(await sortAt(a.id)).toBe('2026-03-01T00:00:00.000Z')
      expect(await sortAt(b.id)).toBe('1970-01-01T00:00:00.000Z')

      // Editing a row whose updated_at is readable again moves sort_at back to it.
      await client`UPDATE kb_articles SET updated_at = '2026-04-01T00:00:00Z' WHERE id = ${a.id}`
      expect(await sortAt(a.id)).toBe('2026-04-01T00:00:00.000Z')
    })

  })

  describe('backfillArticleSortAt', () => {
    // drizzle changes timestamp parsing on the client it wraps, so it gets its own.
    let appClient: postgres.Sql
    beforeAll(() => {
      appClient = postgres(url!, {
        max: 2,
        prepare: false,
        onnotice: () => {},
        connection: { search_path: `${schema},public,pg_catalog`, lock_timeout: 5_000, statement_timeout: 8_000 },
      })
      h.getDb.mockReturnValue(drizzle(appClient))
    })
    afterAll(async () => {
      await appClient?.end()
    })

    it('fills sort_at in batches and leaves updated_at unchanged', async () => {
      const { backfillArticleSortAt } = await import('@/lib/db/queries/kb-sort-at-backfill')
      await client`TRUNCATE kb_articles`
      const stamps = ['2026-01-01 00:00:00+00', '2026-02-01T00:00:00Z', '2026-03-01 12:30:00+00', '2026-04-01T08:00:00Z', '2026-05-01 00:00:00+00']
      for (const at of stamps) await client`INSERT INTO kb_articles (updated_at) VALUES (${at})`
      await client`UPDATE kb_articles SET sort_at = NULL`

      expect(await backfillArticleSortAt(2)).toBe(2)
      expect(await backfillArticleSortAt(2)).toBe(2)
      expect(await backfillArticleSortAt(2)).toBe(1)
      expect(await backfillArticleSortAt(2)).toBe(0)

      const rows = await client<{ ok: boolean; unchanged: boolean }[]>`
        SELECT sort_at = updated_at::timestamptz AS ok, updated_at = ANY(${stamps}) AS unchanged FROM kb_articles`
      expect(rows).toHaveLength(5)
      expect(rows.every((r) => r.ok && r.unchanged)).toBe(true)
    })

    it('lets the backfill finish when some rows have an unreadable updated_at', async () => {
      const { backfillArticleSortAt } = await import('@/lib/db/queries/kb-sort-at-backfill')
      await client`TRUNCATE kb_articles`
      await client`INSERT INTO kb_articles (updated_at, created_at) VALUES ('2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z'), ('garbage', '2026-02-01T00:00:00Z'), ('garbage', 'garbage')`
      await client`UPDATE kb_articles SET sort_at = NULL`
      let total = 0
      for (let filled = await backfillArticleSortAt(2); filled > 0; filled = await backfillArticleSortAt(2)) total += filled
      expect(total).toBe(3)
      const rows = await client<{ at: Date }[]>`SELECT sort_at AS at FROM kb_articles ORDER BY id`
      expect(rows.map((r) => r.at.toISOString())).toEqual([
        '2026-01-01T00:00:00.000Z',
        '2026-02-01T00:00:00.000Z',
        '1970-01-01T00:00:00.000Z',
      ])
    })
  })

  describe('listArticlesPage', () => {
    // drizzle changes timestamp parsing on the client it wraps, so it gets its own.
    let appClient: postgres.Sql
    beforeAll(async () => {
      await client.unsafe(`
        ALTER TABLE kb_articles
          ADD COLUMN IF NOT EXISTS model text NOT NULL DEFAULT 'm',
          ADD COLUMN IF NOT EXISTS model_next text,
          ADD COLUMN IF NOT EXISTS source_ticket_id int,
          ADD COLUMN IF NOT EXISTS source_id int,
          ADD COLUMN IF NOT EXISTS source_page int,
          ADD COLUMN IF NOT EXISTS source_file_id int,
          ADD COLUMN IF NOT EXISTS source_doc_id text,
          ADD COLUMN IF NOT EXISTS published int NOT NULL DEFAULT 1,
          ADD COLUMN IF NOT EXISTS created_by int,
          ADD COLUMN IF NOT EXISTS verified_at text,
          ADD COLUMN IF NOT EXISTS verified_by int,
          ADD COLUMN IF NOT EXISTS verified_content_hash text,
          ADD COLUMN IF NOT EXISTS verification_note text,
          ADD COLUMN IF NOT EXISTS docs_changed_at text,
          ADD COLUMN IF NOT EXISTS docs_changed_source text,
          ADD COLUMN IF NOT EXISTS review_state text NOT NULL DEFAULT 'current',
          ADD COLUMN IF NOT EXISTS review_state_at text,
          ADD COLUMN IF NOT EXISTS review_state_by int,
          ADD COLUMN IF NOT EXISTS review_note text,
          ADD COLUMN IF NOT EXISTS superseded_by_article_id int,
          ADD COLUMN IF NOT EXISTS superseded_by_url text,
          ADD COLUMN IF NOT EXISTS created_at text NOT NULL DEFAULT now();
        CREATE TABLE IF NOT EXISTS tickets (id serial primary key, org_ticket_number int);
        CREATE TABLE IF NOT EXISTS users (id serial primary key, name text, email text);
      `)
      appClient = postgres(url!, {
        max: 2,
        prepare: false,
        onnotice: () => {},
        connection: { search_path: `${schema},public,pg_catalog`, lock_timeout: 5_000, statement_timeout: 8_000 },
      })
      h.getDb.mockReturnValue(drizzle(appClient))
    })
    afterAll(async () => {
      await appClient?.end()
    })

    type Sort = 'newest' | 'oldest'
    const base = { sort: 'newest' as Sort, reviewFilter: 'all' as ReviewFilter, resolutionsOnly: false }

    async function walk(sort: Sort, limit: number, extra: Partial<typeof base> = {}) {
      const { listArticlesPage } = await import('@/lib/db/queries/kb-list')
      const pages: number[][] = []
      let cursor: string | undefined
      for (let i = 0; i < 20; i++) {
        const page = await listArticlesPage(1, { ...base, ...extra, sort, limit, cursor })
        pages.push(page.articles.map((a) => a.id))
        if (!page.nextCursor) break
        cursor = page.nextCursor
      }
      return pages
    }

    it('pages 120 articles as 50, 50, 20 with no gaps or repeats in either order', async () => {
      await client`TRUNCATE kb_articles RESTART IDENTITY`
      // Many rows share a minute so the id tie-breaker decides page edges.
      await client`
        INSERT INTO kb_articles (updated_at)
        SELECT to_char(timestamptz '2026-01-01 00:00:00+00' + ((g / 3) * interval '1 minute') + (g % 3) * interval '1 microsecond',
                       'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
        FROM generate_series(1, 120) g`

      for (const sort of ['newest', 'oldest'] as const) {
        const pages = await walk(sort, 50)
        expect(pages.map((p) => p.length)).toEqual([50, 50, 20])
        const ids = pages.flat()
        expect(new Set(ids).size).toBe(120)
        const expected = await client<{ id: number }[]>`
          SELECT id FROM kb_articles
          ORDER BY COALESCE(sort_at, '1970-01-01T00:00:00Z'::timestamptz) ${client.unsafe(sort === 'newest' ? 'DESC' : 'ASC')},
                   id ${client.unsafe(sort === 'newest' ? 'DESC' : 'ASC')}`
        expect(ids).toEqual(expected.map((r) => r.id))
      }
    })

    it('orders mixed updated_at formats by time', async () => {
      await client`TRUNCATE kb_articles RESTART IDENTITY`
      await client`INSERT INTO kb_articles (updated_at) VALUES
        ('2026-03-01 12:00:00+00'), ('2026-01-01T00:00:00Z'), ('2026-02-01 08:00:00+00'), ('2026-04-01T00:00:00.5Z')`
      const [newest] = await walk('newest', 10)
      const [oldest] = await walk('oldest', 10)
      expect(newest).toEqual([4, 1, 3, 2])
      expect(oldest).toEqual([2, 3, 1, 4])
    })

    it('puts rows without sort_at last for newest and first for oldest', async () => {
      await client`TRUNCATE kb_articles RESTART IDENTITY`
      await client`INSERT INTO kb_articles (updated_at) VALUES ('2026-01-01T00:00:00Z'), ('2026-02-01T00:00:00Z'), ('2026-03-01T00:00:00Z')`
      await client`UPDATE kb_articles SET sort_at = NULL WHERE id IN (1, 3)`
      expect((await walk('newest', 2)).flat()).toEqual([2, 3, 1])
      expect((await walk('oldest', 2)).flat()).toEqual([1, 3, 2])
    })

    it('filters by review state and by saved resolutions, and only published articles', async () => {
      await client`TRUNCATE kb_articles RESTART IDENTITY`
      await client`INSERT INTO tickets (org_ticket_number) VALUES (7)`
      await client`INSERT INTO kb_articles (updated_at, review_state, source_ticket_id, published) VALUES
        ('2026-01-01T00:00:00Z', 'current', NULL, 1),
        ('2026-01-02T00:00:00Z', 'needs_review', NULL, 1),
        ('2026-01-03T00:00:00Z', 'superseded', 1, 1),
        ('2026-01-04T00:00:00Z', 'needs_review', 1, 1),
        ('2026-01-05T00:00:00Z', 'needs_review', NULL, 0)`
      expect((await walk('oldest', 10)).flat()).toEqual([1, 2, 3, 4])
      expect((await walk('oldest', 10, { reviewFilter: 'needs_review' })).flat()).toEqual([2, 4])
      expect((await walk('oldest', 10, { reviewFilter: 'superseded' })).flat()).toEqual([3])
      expect((await walk('oldest', 10, { resolutionsOnly: true })).flat()).toEqual([3, 4])
      expect((await walk('oldest', 10, { resolutionsOnly: true, reviewFilter: 'needs_review' })).flat()).toEqual([4])
    })

    it('never returns another workspace\'s articles', async () => {
      await client`TRUNCATE kb_articles RESTART IDENTITY`
      await client`INSERT INTO kb_articles (org_id, updated_at) VALUES (1, '2026-01-01T00:00:00Z'), (2, '2026-01-02T00:00:00Z'), (1, '2026-01-03T00:00:00Z')`
      expect((await walk('newest', 1)).flat()).toEqual([3, 1])
    })

    it('rejects a cursor it did not issue', async () => {
      const { listArticlesPage, InvalidArticleCursorError } = await import('@/lib/db/queries/kb-list')
      await client`TRUNCATE kb_articles RESTART IDENTITY`
      await client`INSERT INTO kb_articles (updated_at) VALUES ('2026-01-01T00:00:00Z'), ('2026-01-02T00:00:00Z')`
      await expect(listArticlesPage(1, { ...base, limit: 10, cursor: 'x|1' })).rejects.toBeInstanceOf(InvalidArticleCursorError)
      const first = await listArticlesPage(1, { ...base, limit: 10, cursor: '' })
      expect(first.articles.map((a) => a.id)).toEqual([2, 1])
    })

    it('keeps paging correctly when page rows are deleted or edited between requests', async () => {
      const { listArticlesPage } = await import('@/lib/db/queries/kb-list')
      for (const sort of ['newest', 'oldest'] as const) {
        await client`TRUNCATE kb_articles RESTART IDENTITY`
        await client`
          INSERT INTO kb_articles (updated_at)
          SELECT to_char(timestamptz '2026-01-01 00:00:00+00' + g * interval '1 minute', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
          FROM generate_series(1, 9) g`
        const page1 = await listArticlesPage(1, { ...base, sort, limit: 4 })
        const ids = page1.articles.map((a) => a.id)
        expect(ids).toEqual(sort === 'newest' ? [9, 8, 7, 6] : [1, 2, 3, 4])
        const lastId = ids[3]
        const editedId = ids[1]

        await client`DELETE FROM kb_articles WHERE id = ${lastId}`
        await client`UPDATE kb_articles SET updated_at = '2030-01-01T00:00:00Z' WHERE id = ${editedId}`

        const page2 = await listArticlesPage(1, { ...base, sort, limit: 4, cursor: page1.nextCursor! })
        const page2Ids = page2.articles.map((a) => a.id)
        // Nothing from page 1 comes back, and every article after page 1 is still there.
        expect(page2Ids.filter((id) => ids.includes(id))).toEqual([])
        expect(page2Ids).toEqual(sort === 'newest' ? [5, 4, 3, 2] : [5, 6, 7, 8])
      }
    })
    describe('searchArticleTitles', () => {
      const seed = async (rows: { org?: number; q: string; state?: string; published?: number; at: string }[]) => {
        await client`TRUNCATE kb_articles RESTART IDENTITY`
        for (const r of rows) {
          await client`INSERT INTO kb_articles (org_id, question, review_state, published, updated_at)
            VALUES (${r.org ?? 1}, ${r.q}, ${r.state ?? 'current'}, ${r.published ?? 1}, ${r.at})`
        }
      }
      const titles = async (q: string, limit?: number) => {
        const { searchArticleTitles } = await import('@/lib/db/queries/kb-list')
        return (await searchArticleTitles(1, q, limit)).map((r) => r.question)
      }

      beforeAll(async () => {
        await ensureTrigramExtension(client)
        const migration = await readFile('drizzle/0115_kb_question_trgm.sql', 'utf8')
        for (const statement of migration.split('--> statement-breakpoint')) await client.unsafe(statement)
      })

      it('matches part of a title in any case, newest first, and returns ids', async () => {
        await seed([
          { q: 'How to reset a Password', at: '2026-01-01T00:00:00Z' },
          { q: 'Billing questions', at: '2026-01-02T00:00:00Z' },
          { q: 'Password rules', at: '2026-01-03T00:00:00Z' },
        ])
        const { searchArticleTitles } = await import('@/lib/db/queries/kb-list')
        expect(await searchArticleTitles(1, '  password ')).toEqual([
          { id: 3, question: 'Password rules' },
          { id: 1, question: 'How to reset a Password' },
        ])
      })

      it('returns nothing for blank text', async () => {
        await seed([{ q: 'Anything', at: '2026-01-01T00:00:00Z' }])
        expect(await titles('')).toEqual([])
        expect(await titles('   ')).toEqual([])
      })

      it('matches a percent sign only where a title contains one', async () => {
        await seed([
          { q: 'Save 50% on plans', at: '2026-01-01T00:00:00Z' },
          { q: 'Plain title', at: '2026-01-02T00:00:00Z' },
        ])
        expect(await titles('%')).toEqual(['Save 50% on plans'])
      })

      it('matches an underscore only where a title contains one', async () => {
        await seed([
          { q: 'Set the api_key value', at: '2026-01-01T00:00:00Z' },
          { q: 'Plain title', at: '2026-01-02T00:00:00Z' },
        ])
        expect(await titles('_')).toEqual(['Set the api_key value'])
      })

      it('matches a backslash only where a title contains one', async () => {
        await seed([
          { q: 'Windows path C:\\temp', at: '2026-01-01T00:00:00Z' },
          { q: 'Plain title', at: '2026-01-02T00:00:00Z' },
        ])
        expect(await titles('\\')).toEqual(['Windows path C:\\temp'])
      })

      it('leaves out superseded, unpublished and other-workspace titles', async () => {
        await seed([
          { q: 'Refund policy', at: '2026-01-01T00:00:00Z' },
          { q: 'Refund policy old', state: 'superseded', at: '2026-01-02T00:00:00Z' },
          { q: 'Refund policy draft', published: 0, at: '2026-01-03T00:00:00Z' },
          { q: 'Refund policy elsewhere', org: 2, at: '2026-01-04T00:00:00Z' },
          { q: 'Refund policy review', state: 'needs_review', at: '2026-01-05T00:00:00Z' },
        ])
        expect(await titles('refund')).toEqual(['Refund policy review', 'Refund policy'])
      })

      it('respects the limit and clamps it to 1..50', async () => {
        await seed([])
        await client`INSERT INTO kb_articles (question, updated_at)
          SELECT 'Topic ' || g, to_char(timestamptz '2026-01-01 00:00:00+00' + g * interval '1 minute', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
          FROM generate_series(1, 60) g`
        expect(await titles('topic', 3)).toEqual(['Topic 60', 'Topic 59', 'Topic 58'])
        expect(await titles('topic')).toHaveLength(20)
        expect(await titles('topic', 0)).toHaveLength(1)
        expect(await titles('topic', 500)).toHaveLength(50)
      })

      it('can use the trigram index from migration 0115', async () => {
        await seed([])
        await client`INSERT INTO kb_articles (question) SELECT 'Article number ' || g || ' ' || md5(g::text) FROM generate_series(1, 3000) g`
        await client`ANALYZE kb_articles`
        const plan = await client.begin(async (tx) => {
          await tx`SET LOCAL enable_seqscan = off`
          return tx<{ 'QUERY PLAN': string }[]>`EXPLAIN SELECT id FROM kb_articles WHERE question ILIKE ${'%number 12%'}`
        })
        const text = plan.map((r) => r['QUERY PLAN']).join('\n')
        expect(text).toContain('idx_kb_articles_question_trgm')
      })
    })

    it('returns one published article for its own workspace and null for another workspace or an unpublished one', async () => {
      const { getListedArticle } = await import('@/lib/db/queries/kb-list')
      await client`TRUNCATE kb_articles RESTART IDENTITY`
      await client`INSERT INTO kb_articles (org_id, question, published) VALUES
        (1, 'Mine', 1), (2, 'Theirs', 1), (1, 'Draft', 0)`
      const [mine, theirs, draft] = await client<{ id: number }[]>`SELECT id FROM kb_articles ORDER BY id`

      expect((await getListedArticle(1, mine.id))?.question).toBe('Mine')
      expect(await getListedArticle(1, theirs.id)).toBeNull()
      expect(await getListedArticle(1, draft.id)).toBeNull()
      expect(await getListedArticle(1, 999_999)).toBeNull()
      expect(await getListedArticle(1, 3_000_000_000)).toBeNull()
    })

    it('counts published articles per review state and in total, for this workspace only', async () => {
      const { countArticleReviewStates, resetArticleReviewStateCountsCache } = await import('@/lib/db/queries/kb-list')
      await client`TRUNCATE kb_articles RESTART IDENTITY`
      await client`INSERT INTO kb_articles (org_id, review_state, source_ticket_id, published) VALUES
        (1, 'current', 5, 1), (1, 'current', NULL, 1), (1, 'needs_review', 6, 1), (1, 'needs_review', NULL, 1),
        (1, 'needs_review', NULL, 1), (1, 'superseded', 7, 1), (1, 'current', 8, 0),
        (2, 'current', 9, 1), (2, 'needs_review', 9, 1), (2, 'superseded', NULL, 1)`

      resetArticleReviewStateCountsCache()
      expect(await countArticleReviewStates(1)).toEqual({ all: 6, current: 2, needs_review: 3, superseded: 1 })
      expect(await countArticleReviewStates(1, { resolutionsOnly: true })).toEqual({ all: 3, current: 1, needs_review: 1, superseded: 1 })
      expect(await countArticleReviewStates(2)).toEqual({ all: 3, current: 1, needs_review: 1, superseded: 1 })
      expect(await countArticleReviewStates(3)).toEqual({ all: 0, current: 0, needs_review: 0, superseded: 0 })
      resetArticleReviewStateCountsCache()
    })
  })
})
