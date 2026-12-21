import { describe, it, expect, beforeEach, vi } from 'vitest'

// Runs the real query builders through drizzle's pg-proxy driver (no live
// Postgres) and checks the statements and results.

type Call = { sql: string; params: unknown[] }
const { calls, responses } = vi.hoisted(() => ({
  calls: [] as Call[],
  responses: [] as unknown[][][],
}))

vi.mock('@/lib/db/drizzle', async () => {
  const { drizzle } = await import('drizzle-orm/pg-proxy')
  const db = drizzle(async (sqlText: string, params: unknown[]) => {
    calls.push({ sql: sqlText, params })
    return { rows: responses.shift() ?? [] }
  })
  return { getDb: () => db }
})

await import('drizzle-orm/pg-proxy')
const mod = await import('@/lib/db/queries/kb-sources')

beforeEach(() => {
  calls.length = 0
  responses.length = 0
})

const now = new Date('2026-01-01T00:00:00Z')
// Proxy rows are positional, in select order: id, org_id, filename, file_type,
// size_bytes, chunk_count, published, titles_version, created_at, updated_at.
function row(id: number) {
  return [id, 3, `f${id}`, 'md', 1, 2, 1, 1, now, now]
}

describe('listKBSourcesPage', () => {
  it('returns the last returned id as nextCursor when more rows exist', async () => {
    responses.push([row(30), row(20), row(10)])
    const out = await mod.listKBSourcesPage(3, { limit: 2 })
    expect(out.sources.map((s) => s.id)).toEqual([30, 20])
    expect(out.nextCursor).toBe('20')
    expect(calls[0].sql.toLowerCase()).toContain('limit')
    expect(calls[0].params).toEqual([3, 3]) // org filter, then limit + 1
  })

  it('returns a null nextCursor when the page is not full', async () => {
    responses.push([])
    const out = await mod.listKBSourcesPage(3, { limit: 2 })
    expect(out).toEqual({ sources: [], nextCursor: null })
  })

  it('always filters by org and adds cursor and file type conditions when given', async () => {
    responses.push([])
    await mod.listKBSourcesPage(7, { limit: 5, cursor: '42', fileType: 'pdf' })
    const { sql: text, params } = calls[0]
    expect(text.toLowerCase()).toContain('"org_id" = $1')
    expect(text.toLowerCase()).toContain('"id" < $2')
    expect(text.toLowerCase()).toContain('"file_type" = $3')
    expect(text.toLowerCase()).toContain('order by "kb_sources"."id" desc')
    expect(params.slice(0, 3)).toEqual([7, 42, 'pdf'])
    expect(params[3]).toBe(6)
  })

  it('matches any of several file types with an IN list', async () => {
    responses.push([])
    await mod.listKBSourcesPage(7, { limit: 5, fileType: ['pdf', 'md'] })
    const { sql: text, params } = calls[0]
    expect(text.toLowerCase()).toMatch(/"file_type" in \(\$2, \$3\)/)
    expect(params.slice(0, 3)).toEqual([7, 'pdf', 'md'])
  })

  it('matches nothing for an empty list of file types', async () => {
    responses.push([])
    const out = await mod.listKBSourcesPage(7, { limit: 5, fileType: [] })
    expect(out).toEqual({ sources: [], nextCursor: null })
    // The org filter plus a condition that is never true, not a dropped filter
    // that would list every source.
    expect(calls[0].sql.toLowerCase()).toMatch(/where \("kb_sources"\."org_id" = \$1 and false and /)
  })

  it('excludes linked website pages before paging the workspace sources', async () => {
    responses.push([])
    await mod.listKBSourcesPage(9, { limit: 5 })
    expect(calls[0].sql.toLowerCase()).toContain('"org_id" = $1')
    expect(calls[0].sql.toLowerCase()).not.toContain('"id" <')
    expect(calls[0].sql.toLowerCase()).not.toContain('"file_type" =')
    expect(calls[0].sql.toLowerCase().replace(/\s+/g, ' ')).toContain(
      'not exists ( select 1 from "kb_url_pages" where "kb_url_pages"."source_id" = "kb_sources"."id" and "kb_url_pages"."org_id" = "kb_sources"."org_id" )',
    )
  })

  it.each(['abc', '0', '-1', '1e3', '01', ' 5', '5abc', '', '1.5', '99999999999999999999'])(
    'rejects cursor %j before querying',
    async (cursor) => {
      await expect(mod.listKBSourcesPage(3, { limit: 2, cursor })).rejects.toBeInstanceOf(
        mod.InvalidCursorError,
      )
      expect(calls).toHaveLength(0)
    },
  )
})

describe('countKBSourceTotals', () => {
  it('returns numbers when the database sends the sums as strings', async () => {
    responses.push([['4', '120']])
    const out = await mod.countKBSourceTotals(3)
    expect(out).toEqual({ sources: 4, chunks: 120 })
    expect(calls).toHaveLength(1)
    expect(calls[0].sql.toLowerCase()).toContain('coalesce')
    expect(calls[0].params).toContain(3)
  })

  it('returns zeros when the org has no sources', async () => {
    responses.push([['0', '0']])
    expect(await mod.countKBSourceTotals(3)).toEqual({ sources: 0, chunks: 0 })
  })
})
