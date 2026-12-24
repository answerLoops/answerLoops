import { describe, it, expect, vi, beforeEach } from 'vitest'
import { drizzle } from 'drizzle-orm/pg-proxy'
import fs from 'fs'
import path from 'path'

/**
 * lib/db/queries/kb.ts retrieval helpers driven through drizzle's pg-proxy
 * driver: real compiled SQL, scripted rows, no database.
 */

type Call = { sql: string; params: unknown[] }
let calls: Call[]
let failing: RegExp | null
let extversion: string | null
let countResult = 0
let annRows: unknown[][] = []
// When set, the nth look at the index returns annLooks[n] (the last one repeats).
let annLooks: unknown[][][] | null = null
let annCalls = 0

function install() {
  const fakeDb = drizzle(async (sqlText: string, params: unknown[]) => {
    const text = sqlText.replace(/\s+/g, ' ').trim().toLowerCase()
    calls.push({ sql: text, params })
    if (failing && failing.test(text)) throw new Error('unrecognized configuration parameter')
    if (text.includes('kb_org_article_counts')) return { rows: [[countResult]] }
    if (text.includes('pg_extension')) return { rows: extversion === null ? [] : [{ extversion }] }
    if (text.startsWith('select') && text.includes('"kb_articles"') && text.includes('halfvec')) {
      if (!annLooks) return { rows: annRows }
      return { rows: annLooks[Math.min(annCalls++, annLooks.length - 1)] }
    }
    return { rows: [] }
  })
  const withTx = Object.assign(Object.create(fakeDb), {
    transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
      calls.push({ sql: 'begin', params: [] })
      try {
        const out = await fn(withTx)
        calls.push({ sql: 'commit', params: [] })
        return out
      } catch (e) {
        calls.push({ sql: 'rollback', params: [] })
        throw e
      }
    },
  })
  vi.doMock('@/lib/db/drizzle', () => ({ getDb: () => withTx }))
  vi.resetModules()
}

beforeEach(() => {
  calls = []
  failing = null
  extversion = '0.8.0'
  countResult = 0
  annRows = []
  annLooks = null
  annCalls = 0
  install()
})

describe('searchArticles', () => {
  const setConfig = () => calls.filter((c) => c.sql.includes('set_config'))

  it('sets ef_search and strict_order in one statement inside the transaction, before the query', async () => {
    const { searchArticles } = await import('@/lib/db/queries/kb')
    await searchArticles([0.1, 0.2], 5, 3)
    const order = calls.map((c) => c.sql)
    const cfg = order.findIndex((q) => q.includes('set_config'))
    const select = order.findIndex((q) => q.startsWith('select') && !q.includes('set_config') && !q.includes('pg_extension'))
    expect(order.indexOf('begin')).toBeGreaterThan(order.findIndex((q) => q.includes('pg_extension')))
    expect(order[order.indexOf('begin') + 1]).toContain('set_config')
    expect(setConfig()).toHaveLength(1)
    expect(cfg).toBeGreaterThan(0)
    expect(select).toBeGreaterThan(cfg)
    // The size check for the exact fallback runs after the search transaction commits.
    expect(order.indexOf('commit')).toBe(order.findIndex((q) => q.includes('kb_org_article_counts')) - 1)
    const stmt = setConfig()[0]
    expect(stmt.sql).toContain("'hnsw.ef_search'")
    expect(stmt.sql).toContain("'hnsw.iterative_scan'")
    expect(stmt.sql).toMatch(/, true\)/)
    expect(stmt.params).toContain('200')
    expect(stmt.sql).toContain("'hnsw.max_scan_tuples'")
    expect(stmt.sql).toContain("'hnsw.scan_mem_multiplier'")
    expect(stmt.params).toEqual(expect.arrayContaining(['200', '100000', '2']))
    expect(stmt.sql).not.toContain('relaxed_order')
    expect(calls.some((c) => c.sql.includes('savepoint') || c.sql.includes('set local'))).toBe(false)
  })

  it('uses strict ordering, never relaxed, when iterative scans are supported', async () => {
    const { searchArticles } = await import('@/lib/db/queries/kb')
    await searchArticles([0.1], 5, 3)
    const all = JSON.stringify(calls)
    expect(all).toContain('strict_order')
    expect(all).not.toContain('relaxed_order')
  })

  it('accepts newer pgvector versions', async () => {
    extversion = '0.10.1'
    install()
    const { searchArticles } = await import('@/lib/db/queries/kb')
    await searchArticles([0.1], 5, 3)
    expect(setConfig()[0].sql).toContain('hnsw.iterative_scan')
  })

  it('sets only ef_search on a pgvector build older than 0.8', async () => {
    extversion = '0.7.4'
    install()
    const { searchArticles } = await import('@/lib/db/queries/kb')
    await expect(searchArticles([0.1], 5, 3)).resolves.toEqual([])
    expect(setConfig()).toHaveLength(1)
    expect(setConfig()[0].sql).toContain('hnsw.ef_search')
    expect(setConfig()[0].sql).not.toContain('iterative_scan')
    expect(setConfig()[0].sql).not.toContain('max_scan_tuples')
    expect(setConfig()[0].sql).not.toContain('scan_mem_multiplier')
    expect(JSON.stringify(calls)).not.toContain('strict_order')
    expect(JSON.stringify(calls)).not.toContain('relaxed_order')
  })

  it('treats a missing extension row as unsupported', async () => {
    extversion = null
    install()
    const { searchArticles } = await import('@/lib/db/queries/kb')
    await searchArticles([0.1], 5, 3)
    expect(setConfig()[0].sql).not.toContain('iterative_scan')
  })

  it('treats a failed version lookup as unsupported and still searches', async () => {
    failing = /pg_extension/
    const { searchArticles } = await import('@/lib/db/queries/kb')
    await expect(searchArticles([0.1], 5, 3)).resolves.toEqual([])
    expect(setConfig()).toHaveLength(1)
    expect(setConfig()[0].sql).not.toContain('iterative_scan')
    expect(calls.map((c) => c.sql)).toContain('commit')
    expect(calls.map((c) => c.sql)).not.toContain('rollback')
  })

  it('looks up pgvector support once per process', async () => {
    const { searchArticles } = await import('@/lib/db/queries/kb')
    await searchArticles([0.1], 5, 3)
    await searchArticles([0.1], 5, 3)
    await searchArticles([0.1], 5, 3)
    expect(calls.filter((c) => c.sql.includes('pg_extension'))).toHaveLength(1)
    expect(setConfig()).toHaveLength(3)
  })

  it('compares versions numerically', async () => {
    const { isIterativeScanVersion } = await import('@/lib/db/queries/kb')
    expect(isIterativeScanVersion('0.8.0')).toBe(true)
    expect(isIterativeScanVersion('0.10.0')).toBe(true)
    expect(isIterativeScanVersion('1.0.0')).toBe(true)
    expect(isIterativeScanVersion('0.7.9')).toBe(false)
    expect(isIterativeScanVersion('garbage')).toBe(false)
  })

  it('keeps the org, published and pinned-model filters', async () => {
    const { searchArticles } = await import('@/lib/db/queries/kb')
    await searchArticles([0.1], 5, 3)
    const q = calls.find((c) => c.sql.startsWith('select') && c.sql.includes('"kb_articles"'))!
    expect(q.sql).toContain('"org_id" = $')
    expect(q.sql).toContain('"published" = $')
    expect(q.sql).toContain('embedding_model_in_use')
  })

  it('orders by the half-precision expression and selects no embedding columns', async () => {
    const { searchArticles } = await import('@/lib/db/queries/kb')
    await searchArticles([0.1], 5, 3)
    const q = calls.find((c) => c.sql.startsWith('select') && c.sql.includes('"kb_articles"'))!
    const order = q.sql.slice(q.sql.indexOf('order by'))
    expect(order).toContain('::halfvec(1536) <=>')
    const columns = q.sql.slice(0, q.sql.indexOf(' from ')).replace(/\("embedding_vec"::halfvec\(1536\) <=> \$\d+::halfvec\(1536\)\)/, '')
    expect(columns).not.toMatch(/"embedding(_vec)?(_next)?"/)
  })
})

describe('searchArticles exact fallback', () => {
  const exactRuns = () => calls.filter((c) => c.sql.includes('materialized'))
  const countRuns = () => calls.filter((c) => c.sql.includes('kb_org_article_counts'))

  it('never repeats the search exactly when the workspace is over the exact-search size', async () => {
    const { EXACT_SEARCH_MAX_ARTICLES } = await import('@/lib/db/queries/kb')
    countResult = EXACT_SEARCH_MAX_ARTICLES + 1
    install()
    const { searchArticles } = await import('@/lib/db/queries/kb')
    await expect(searchArticles([0.1], 5, 3)).resolves.toEqual([])
    expect(countRuns()).toHaveLength(1)
    expect(exactRuns()).toHaveLength(0)
  })

  it('skips the exact search for an empty workspace', async () => {
    countResult = 0
    install()
    const { searchArticles } = await import('@/lib/db/queries/kb')
    await searchArticles([0.1], 5, 3)
    expect(exactRuns()).toHaveLength(0)
  })

  it('repeats a short search exactly for a small workspace, with the same filters and the distance bar', async () => {
    countResult = 40
    install()
    const { searchArticles } = await import('@/lib/db/queries/kb')
    await searchArticles([0.1], 5, 3)
    const runs = exactRuns()
    expect(runs).toHaveLength(1)
    const q = runs[0].sql
    expect(q).toContain('with c as materialized')
    expect(q).toContain('"org_id" = $')
    expect(q).toContain('"published" = 1')
    expect(q).toContain("<> 'superseded'")
    expect(q).toContain('embedding_model_in_use')
    expect(q).toContain('is not null')
    expect(q).not.toContain('halfvec')
    expect(q).toMatch(/\("kb_articles"."embedding_vec" <=> \$\d+::vector\) as match_distance/)
    expect(q).toMatch(/where match_distance <= \$\d+/)
    // The copy check normalises whitespace with the same \s+ the answer-hash index uses.
    expect(q).toContain("regexp_replace(\"kb_articles\".\"answer\", '\\s+', ' ', 'g')")
    expect(q).toContain('order by nearest.match_distance, nearest.match_id')
    expect(runs[0].params).toContain(15)
  })
})

describe('searchArticles per-document limit', () => {
  const NOW = '2026-01-01T00:00:00.000Z'
  type Doc = { sourceId?: number | null; file?: number | null; page?: number | null; doc?: string | null; own?: boolean }
  // Row layout follows kbArticleListColumns, then the distance, then whether the
  // article is a document of its own (ownSearchDocument).
  const row = (id: number, distance: number, d: Doc = {}) => {
    const values: Record<string, unknown> = {
      id, orgId: 3, question: `question ${id}`, answer: `answer ${id}`, model: 'm', published: 1,
      sourceId: d.sourceId ?? null, sourceFileId: d.file ?? null, sourcePage: d.page ?? null, sourceDocId: d.doc ?? null,
      reviewState: 'current', createdAt: NOW, updatedAt: NOW, sortAt: NOW,
    }
    return [
      ...Object.keys(kbArticleListColumnsRef).map((k) => (k in values ? values[k] : null)),
      distance,
      d.own ?? false,
    ]
  }
  let kbArticleListColumnsRef: Record<string, unknown> = {}
  beforeEach(async () => {
    kbArticleListColumnsRef = (await import('@/lib/db/queries/kb')).kbArticleListColumns
  })

  it('keeps two results from one document and fills the rest from other articles', async () => {
    annRows = [
      row(1, 0.01, { sourceId: 7 }), row(2, 0.02, { sourceId: 7 }), row(3, 0.03, { sourceId: 7 }),
      row(4, 0.04, { sourceId: 7 }), row(5, 0.05, { sourceId: 7 }), row(6, 0.06, { sourceId: 7 }),
      row(7, 0.1, { sourceId: 8 }), row(8, 0.2), row(9, 0.3),
    ]
    install()
    const { searchArticles } = await import('@/lib/db/queries/kb')
    const found = await searchArticles([0.1], 4, 3)
    expect(found.map((a) => a.id)).toEqual([1, 2, 7, 8])
  })

  it('gives each page of one Notion source its own two places', async () => {
    annRows = [
      row(1, 0.01, { sourceId: 7, doc: 'page-a' }), row(2, 0.02, { sourceId: 7, doc: 'page-a' }),
      row(3, 0.03, { sourceId: 7, doc: 'page-a' }), row(4, 0.04, { sourceId: 7, doc: 'page-b' }),
      row(5, 0.05, { sourceId: 7, doc: 'page-b' }), row(6, 0.06, { sourceId: 7, doc: 'page-c' }),
    ]
    install()
    const { searchArticles } = await import('@/lib/db/queries/kb')
    const found = await searchArticles([0.1], 5, 3)
    expect(found.map((a) => a.id)).toEqual([1, 2, 4, 5, 6])
  })

  it('gives each repository file and each discussion its own two places', async () => {
    annRows = [
      row(1, 0.01, { sourceId: 7, file: 1 }), row(2, 0.02, { sourceId: 7, file: 1 }), row(3, 0.03, { sourceId: 7, file: 1 }),
      row(4, 0.04, { sourceId: 7, file: 2 }), row(5, 0.05, { sourceId: 7, page: 12 }),
    ]
    install()
    const { searchArticles } = await import('@/lib/db/queries/kb')
    const found = await searchArticles([0.1], 4, 3)
    expect(found.map((a) => a.id)).toEqual([1, 2, 4, 5])
  })

  it('does not limit an article that records no page or file (a document of its own)', async () => {
    annRows = [
      row(1, 0.01, { sourceId: 7, own: true }), row(2, 0.02, { sourceId: 7, own: true }),
      row(3, 0.03, { sourceId: 7, own: true }), row(4, 0.04, { sourceId: 7, own: true }),
    ]
    install()
    const { searchArticles } = await import('@/lib/db/queries/kb')
    const found = await searchArticles([0.1], 4, 3)
    expect(found.map((a) => a.id)).toEqual([1, 2, 3, 4])
  })

  it('does not limit articles without a source', async () => {
    annRows = [row(1, 0.01), row(2, 0.02), row(3, 0.03)]
    install()
    const { searchArticles } = await import('@/lib/db/queries/kb')
    const found = await searchArticles([0.1], 3, 3)
    expect(found.map((a) => a.id)).toEqual([1, 2, 3])
  })

  it('looks at the index again, past rows already read and full documents, in a workspace too large to scan exactly', async () => {
    // limit 3 asks for 9 candidates per look. Look 1 is nine sections of one file.
    annLooks = [
      [1, 2, 3, 4, 5, 6, 7, 8, 9].map((id) => row(id, 0.01 * id, { sourceId: 7, file: 1 })),
      [row(10, 0.2, { sourceId: 8 }), row(11, 0.3, { sourceId: 9 })],
    ]
    countResult = 50_000
    install()
    const { searchArticles } = await import('@/lib/db/queries/kb')
    const found = await searchArticles([0.1], 3, 3)
    expect(found.map((a) => a.id)).toEqual([1, 2, 10])
    const looks = calls.filter((c) => c.sql.startsWith('select') && c.sql.includes('halfvec'))
    expect(looks).toHaveLength(2)
    expect(looks[0].sql).not.toContain('not in')
    // The second look leaves out every row already read and the full document.
    expect(looks[1].sql).toContain('not in')
    expect(looks[1].params).toEqual(expect.arrayContaining([1, 2, 3, 4, 5, 6, 7, 8, 9]))
  })

  it('stops after four looks', async () => {
    annLooks = [[1, 2, 3, 4, 5, 6, 7, 8, 9].map((id) => row(id, 0.01 * id, { sourceId: 7, file: 1 }))]
    countResult = 50_000
    install()
    const { searchArticles } = await import('@/lib/db/queries/kb')
    await searchArticles([0.1], 3, 3)
    expect(calls.filter((c) => c.sql.startsWith('select') && c.sql.includes('halfvec'))).toHaveLength(4)
  })

  it('repeats the search exactly when the limited result is short', async () => {
    annRows = [1, 2, 3, 4, 5, 6].map((id) => row(id, 0.01 * id, { sourceId: 7 }))
    countResult = 40
    install()
    const { searchArticles } = await import('@/lib/db/queries/kb')
    await searchArticles([0.1], 4, 3)
    expect(calls.filter((c) => c.sql.includes('materialized'))).toHaveLength(1)
  })

  it('does not repeat the search when the limited result is full', async () => {
    annRows = [
      row(1, 0.01, { sourceId: 7 }), row(2, 0.02, { sourceId: 7 }), row(3, 0.03, { sourceId: 7 }),
      row(4, 0.04, { sourceId: 8 }), row(5, 0.05, { sourceId: 9 }),
    ]
    countResult = 40
    install()
    const { searchArticles } = await import('@/lib/db/queries/kb')
    const found = await searchArticles([0.1], 4, 3)
    expect(found.map((a) => a.id)).toEqual([1, 2, 4, 5])
    expect(calls.filter((c) => c.sql.includes('materialized'))).toHaveLength(0)
  })
})

describe('textSearchArticles', () => {
  it('matches case-insensitively', async () => {
    const { textSearchArticles } = await import('@/lib/db/queries/kb')
    await textSearchArticles('Reset', 5, 3)
    const q = calls.find((c) => c.sql.startsWith('select'))!
    expect(q.sql).toContain('ilike')
    expect(q.sql).not.toMatch(/ like /)
  })

  it('treats percent, underscore and backslash in the query as literal text', async () => {
    const { textSearchArticles } = await import('@/lib/db/queries/kb')
    const { escapeLike } = await import('@/lib/db/like')
    expect(escapeLike('100%_a\\b')).toBe('100\\%\\_a\\\\b')
    await textSearchArticles('50%_off', 5, 3)
    const q = calls.find((c) => c.sql.startsWith('select'))!
    expect(q.params).toContain('%50\\%\\_off%')
  })
})

describe('migration 0057', () => {
  const file = fs.readdirSync(path.join(process.cwd(), 'drizzle')).find((f) => f.startsWith('0057_'))!
  const sqlText = fs.readFileSync(path.join(process.cwd(), 'drizzle', file), 'utf8')

  it('adds the org and published index idempotently', () => {
    expect(sqlText).toMatch(/CREATE INDEX IF NOT EXISTS idx_kb_articles_org_published ON kb_articles \(org_id, published\)/)
  })

  it('adds the review counters idempotently', () => {
    expect(sqlText).toMatch(/ADD COLUMN IF NOT EXISTS merge_day DATE/)
    expect(sqlText).toMatch(/ADD COLUMN IF NOT EXISTS merge_day_count INTEGER NOT NULL DEFAULT 0/)
  })

  it('separates statements with the breakpoint marker the runner splits on', () => {
    expect(sqlText.match(/--> statement-breakpoint/g)).toHaveLength(2)
  })
})
