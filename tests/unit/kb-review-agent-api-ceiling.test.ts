import { describe, it, expect, vi, beforeEach } from 'vitest'
import { drizzle } from 'drizzle-orm/pg-proxy'

/**
 * recordReviewItem's per-source share for Agent API and MCP questions, driven
 * through drizzle's pg-proxy driver: real compiled SQL, scripted rows, no
 * database. An 'agent_api' insert must count that source's pending rows against
 * its own smaller ceiling in the same guarded statement; other sources must
 * not; and a duplicate still merges whatever the counts are.
 */

type Call = { sql: string; params: unknown[]; method: string }

let calls: Call[]
let respond: (c: Call) => unknown[][]

function install() {
  const fakeDb = drizzle(async (sqlText: string, params: unknown[], method: 'all' | 'execute' | 'get' | 'values' | 'run') => {
    const call = { sql: sqlText.replace(/\s+/g, ' ').trim().toLowerCase(), params, method }
    calls.push(call)
    return { rows: respond(call) }
  })
  const db = Object.assign(Object.create(fakeDb), {
    transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(fakeDb),
  })
  vi.doMock('@/lib/db/drizzle', () => ({ getDb: () => db }))
  vi.resetModules()
}

const isInsert = (c: Call) => c.sql.startsWith('insert into kb_review_items')
const SOURCE_CLAUSE = "and source = 'agent_api') <"

beforeEach(() => {
  calls = []
  respond = (c) => (isInsert(c) ? [[1]] : [])
  install()
})

const input = (source: 'ticket' | 'widget' | 'discord' | 'agent_api') => ({
  source,
  question: 'q?',
  answer: 'a',
  embedding: [0.1, 0.2],
})

describe('recordReviewItem source ceiling', () => {
  it('sets the Agent API share at 100, below the whole-queue ceiling', async () => {
    const { MAX_PENDING_AGENT_API_REVIEW_ITEMS, MAX_PENDING_REVIEW_ITEMS } = await import('@/lib/db/queries/kb-review')
    expect(MAX_PENDING_AGENT_API_REVIEW_ITEMS).toBe(100)
    expect(MAX_PENDING_AGENT_API_REVIEW_ITEMS).toBeLessThan(MAX_PENDING_REVIEW_ITEMS)
  })

  it("an 'agent_api' insert also counts pending agent_api rows for the org against 100", async () => {
    const { recordReviewItem, MAX_PENDING_REVIEW_ITEMS } = await import('@/lib/db/queries/kb-review')
    expect(await recordReviewItem(input('agent_api'), 3)).toBe('created')
    const ins = calls.find(isInsert)!
    // Both guards in one statement: the whole queue, then this source's share.
    expect(ins.sql.match(/select count\(\*\) from kb_review_items/g)).toHaveLength(2)
    expect(ins.sql).toContain(SOURCE_CLAUSE)
    expect(ins.sql).toMatch(/and status = 'pending' and source = 'agent_api'\) < \$\d+/)
    expect(ins.params).toContain(100)
    expect(ins.params).toContain(MAX_PENDING_REVIEW_ITEMS)
    // The per-source count is scoped to the same org as everything else.
    expect(ins.params.filter((p) => p === 3).length).toBeGreaterThanOrEqual(3)
    expect(ins.params).toContain('agent_api')
  })

  it.each(['widget', 'discord', 'ticket'] as const)("a '%s' insert gets only the whole-queue ceiling", async (source) => {
    const { recordReviewItem } = await import('@/lib/db/queries/kb-review')
    expect(await recordReviewItem(input(source), 3)).toBe('created')
    const ins = calls.find(isInsert)!
    expect(ins.sql.match(/select count\(\*\) from kb_review_items/g)).toHaveLength(1)
    expect(ins.sql).not.toContain("source = 'agent_api'")
    expect(ins.params).not.toContain(100)
    expect(ins.params).toContain(source)
  })

  it("returns 'full' when the guarded agent_api insert adds no row", async () => {
    respond = () => []
    const { recordReviewItem } = await import('@/lib/db/queries/kb-review')
    expect(await recordReviewItem(input('agent_api'), 3)).toBe('full')
    expect(calls.some(isInsert)).toBe(true)
  })

  it('an agent_api duplicate still merges into the existing item without trying to insert', async () => {
    respond = (c) => (c.sql.startsWith('select') && c.sql.includes('<=') ? [[42]] : [])
    const { recordReviewItem } = await import('@/lib/db/queries/kb-review')
    expect(await recordReviewItem(input('agent_api'), 3)).toBe('merged')
    expect(calls.some(isInsert)).toBe(false)
    expect(calls.some((c) => c.sql.includes(SOURCE_CLAUSE))).toBe(false)
  })
})
