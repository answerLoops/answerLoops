import { describe, it, expect, beforeEach, vi } from 'vitest'

// Runs the real swapKBSource builder through drizzle's pg-proxy driver (no live
// Postgres) and checks which statements it emits.

type Call = { sql: string; params: unknown[] }
const { calls, lockCalls, responses } = vi.hoisted(() => ({
  calls: [] as Call[],
  // The article lock statements, with how many other statements ran before each.
  lockCalls: [] as Array<Call & { at: number }>,
  responses: [] as Array<Array<Record<string, unknown>>>,
}))

vi.mock('@/lib/db/drizzle', async () => {
  const { drizzle } = await import('drizzle-orm/pg-proxy')
  const db = drizzle(async (sqlText: string, params: unknown[]) => {
    // The workspace's article lock (advisory lock, then the counter row) is
    // recorded apart and comes back empty; scripted rows answer the rest.
    if (/pg_advisory_xact_lock|"kb_org_article_counts".*for update/.test(sqlText)) {
      lockCalls.push({ sql: sqlText, params, at: calls.length })
      return { rows: [] }
    }
    calls.push({ sql: sqlText, params })
    return { rows: responses.shift() ?? [] }
  })
  // The proxy driver has no transaction support; run the callback against the
  // same recording client so the emitted statements are still observable.
  const wrapped = Object.assign(Object.create(db), {
    transaction: async <T>(fn: (tx: typeof db) => Promise<T>) => fn(db),
  })
  return { getDb: () => wrapped }
})

// Load these once while the file is collected. Cold-loading them can take
// several seconds on a busy machine, and inside the first test that load
// counts against the test's 5s timeout. Later imports in this file reuse the
// packages loaded here.
await import('drizzle-orm/pg-proxy')
await import('@/lib/db/queries/kb-sources')

beforeEach(() => {
  calls.length = 0
  lockCalls.length = 0
  responses.length = 0
})

const input = { orgId: 3, newSourceId: 200, targetFilename: 'acme/docs', published: 1 as const }

describe('swapKBSource', () => {
  it('leaves the existing source in place when the replacement no longer exists', async () => {
    const { swapKBSource } = await import('@/lib/db/queries/kb-sources')
    responses.push([]) // replacement lookup finds nothing

    await expect(swapKBSource(input)).rejects.toThrow(/left in place/)

    const statements = calls.map((c) => c.sql.toLowerCase())
    expect(statements.some((s) => s.startsWith('delete from'))).toBe(false)
    expect(statements.some((s) => s.startsWith('update'))).toBe(false)
  })

  it('locks the replacement, then retires the old source without touching the replacement', async () => {
    const { swapKBSource } = await import('@/lib/db/queries/kb-sources')
    responses.push([{ id: 200 }])

    await swapKBSource(input)

    const lookup = calls.find((c) => c.sql.toLowerCase().startsWith('select'))
    expect(lookup?.sql.toLowerCase()).toContain('for update')

    const del = calls.find((c) => c.sql.toLowerCase().startsWith('delete from'))
    expect(del).toBeDefined()
    expect(del!.sql).toMatch(/"id"\s*<>\s*\$/)
    expect(del!.params).toContain(200)
    expect(del!.params).toContain('acme/docs')

    const order = calls.map((c) => c.sql.toLowerCase().split(' ')[0])
    expect(order.indexOf('select')).toBeLessThan(order.indexOf('delete'))
    expect(order.filter((s) => s === 'update')).toHaveLength(2)
  })

  it("takes the workspace's article lock before any other statement", async () => {
    const { swapKBSource } = await import('@/lib/db/queries/kb-sources')
    responses.push([{ id: 200 }])

    await swapKBSource(input)

    expect(lockCalls).toHaveLength(2)
    expect(lockCalls[0].sql.toLowerCase()).toContain('pg_advisory_xact_lock')
    expect(lockCalls[0].params).toContain(3)
    expect(lockCalls[1].sql.toLowerCase()).toContain('for update')
    expect(lockCalls[1].params).toContain(3)
    expect(lockCalls.every((c) => c.at === 0)).toBe(true)
  })

  it('checks the net article count after retiring the old source and before publishing the replacement', async () => {
    const { swapKBSource } = await import('@/lib/db/queries/kb-sources')
    responses.push([{ id: 200 }])
    await swapKBSource(input)

    const statements = calls.map((c) => c.sql)
    const retirement = statements.findIndex((s) => s.startsWith('delete from'))
    const count = statements.findIndex((s) => s.includes('"kb_org_article_counts"'))
    const publication = statements.findIndex((s) => s.startsWith('update'))
    expect(retirement).toBeGreaterThanOrEqual(0)
    expect(count).toBeGreaterThan(retirement)
    expect(publication).toBeGreaterThan(count)
  })
})
