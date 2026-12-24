import { describe, it, expect, beforeEach, vi } from 'vitest'

// Runs the real bulkDeleteKb through drizzle's pg-proxy driver (no live
// Postgres) and checks the statement it sends. The route test mocks this
// function, so this is what proves the delete stays inside the workspace.

type Call = { sql: string; params: unknown[] }
const { calls, responses } = vi.hoisted(() => ({
  calls: [] as Call[],
  responses: [] as unknown[][][],
}))

vi.mock('@/lib/db/drizzle', async () => {
  const { drizzle } = await import('drizzle-orm/pg-proxy')
  const db = drizzle(async (sqlText: string, params: unknown[]) => {
    calls.push({ sql: sqlText, params })
    // The article lock statements come back empty; scripted rows answer the delete.
    if (!sqlText.trimStart().toLowerCase().startsWith('delete')) return { rows: [] }
    return { rows: responses.shift() ?? [] }
  })
  // The proxy driver has no transaction support; run the callback against the
  // same recording client so every statement is still observable.
  const wrapped = Object.assign(Object.create(db), {
    transaction: async <T>(fn: (tx: typeof db) => Promise<T>) => fn(db),
  })
  return { getDb: () => wrapped }
})

const mod = await import('@/lib/db/queries/kb-bulk-delete')

beforeEach(() => {
  calls.length = 0
  responses.length = 0
})

function normalized(text: string) {
  return text.replace(/\s+/g, ' ').toLowerCase()
}

// The delete statement, after the workspace's article lock.
function deletes() {
  return calls.filter((c) => normalized(c.sql).trimStart().startsWith('delete'))
}

// The advisory lock, then the counter row FOR UPDATE, then the delete.
function expectLockedBeforeDelete(orgId: number) {
  const texts = calls.map((c) => normalized(c.sql))
  expect(texts).toHaveLength(3)
  expect(texts[0]).toContain('pg_advisory_xact_lock')
  expect(calls[0].params).toContain(orgId)
  expect(texts[1]).toContain('kb_org_article_counts')
  expect(texts[1]).toContain('for update')
  expect(calls[1].params).toContain(orgId)
  expect(texts[2].trimStart()).toMatch(/^delete/)
}

describe('bulkDeleteKb', () => {
  it("deletes only article rows in the caller's workspace", async () => {
    responses.push([[1], [2], [3]])
    await mod.bulkDeleteKb(7, 'article', [1, 2, 3])
    expectLockedBeforeDelete(7)
    const [del] = deletes()
    const text = normalized(del.sql)
    expect(text).toContain('delete from kb_articles')
    expect(text).not.toContain('kb_sources')
    expect(text).toContain('org_id = $1')
    expect(text).toContain('id = any(array[$2, $3, $4]::int[])')
    expect(del.params).toEqual([7, 1, 2, 3])
  })

  it("deletes only source rows in the caller's workspace", async () => {
    responses.push([[10], [11]])
    await mod.bulkDeleteKb(4, 'source', [10, 11])
    expectLockedBeforeDelete(4)
    const [del] = deletes()
    const text = normalized(del.sql)
    expect(text).toContain('delete from kb_sources')
    expect(text).not.toContain('kb_articles')
    expect(text).toContain('org_id = $1')
    expect(text).toContain('id = any(array[$2, $3]::int[])')
    expect(del.params).toEqual([4, 10, 11])
  })

  it('sends a repeated id only once', async () => {
    responses.push([[5], [6]])
    await mod.bulkDeleteKb(2, 'article', [5, 6, 5, 6, 5])
    expect(deletes()[0].params).toEqual([2, 5, 6])
  })

  it('returns 0 and runs no query when given no ids', async () => {
    expect(await mod.bulkDeleteKb(2, 'article', [])).toBe(0)
    expect(await mod.bulkDeleteKb(2, 'source', [])).toBe(0)
    expect(calls).toHaveLength(0)
  })

  it('returns the number of rows the database deleted', async () => {
    // Two of the three ids belong to another workspace, so one row goes.
    responses.push([[1]])
    expect(await mod.bulkDeleteKb(7, 'article', [1, 2, 3])).toBe(1)
  })
})
