import { describe, it, expect, vi, beforeEach } from 'vitest'
import { PgDialect } from 'drizzle-orm/pg-core'
import type { SQL } from 'drizzle-orm'

// Behavioural tests for the FAQ review queries in lib/db/queries/faq.ts.
// getDb() is replaced with a recording query builder; the conditions the
// queries pass to drizzle are rendered to SQL with PgDialect, so assertions
// check the real filters and their bound parameters rather than only that a
// method was called.

type Call = { method: string; args: unknown[] }

const state: { calls: Call[]; result: unknown[] } = { calls: [], result: [] }

function builder() {
  const b: Record<string, unknown> = {}
  for (const method of [
    'select', 'from', 'where', 'orderBy', 'limit',
    'insert', 'values', 'onConflictDoUpdate',
    'update', 'set', 'delete', 'returning',
  ]) {
    b[method] = (...args: unknown[]) => {
      state.calls.push({ method, args })
      return b
    }
  }
  // Awaiting the chain resolves to the rows the test configured.
  b.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
    Promise.resolve(state.result).then(resolve, reject)
  return b
}

vi.mock('@/lib/db/drizzle', () => ({ getDb: () => builder() }))

const { getLatestFAQ, getFAQDraft, saveFAQDraft, publishFAQDraft, discardFAQDraft } = await import(
  '@/lib/db/queries/faq'
)
const { faqSnapshots } = await import('@/lib/db/schema')

const dialect = new PgDialect()
const render = (cond: unknown) => dialect.sqlToQuery(cond as SQL)
const argsOf = (method: string) => {
  const c = state.calls.filter((x) => x.method === method)
  expect(c).toHaveLength(1)
  return c[0].args
}
const methods = () => state.calls.map((c) => c.method)

const row = (overrides: Partial<typeof faqSnapshots.$inferSelect> = {}): typeof faqSnapshots.$inferSelect => ({
  id: 7,
  orgId: 3,
  weekStart: '2026-11-16',
  weekEnd: '2026-11-22',
  content: '## Q\nA',
  ticketCount: 12,
  generatedAt: '2026-11-23T10:00:00.000Z',
  status: 'published',
  publishedAt: '2026-11-23T11:00:00.000Z',
  publishedBy: 9,
  ...overrides,
})

beforeEach(() => {
  state.calls = []
  state.result = []
})

describe('getLatestFAQ', () => {
  it('only reads published snapshots of the given workspace', async () => {
    state.result = [row()]
    await getLatestFAQ(3)
    expect(methods()).toContain('from')
    expect(argsOf('from')[0]).toBe(faqSnapshots)
    const q = render(argsOf('where')[0])
    expect(q.sql).toBe('("faq_snapshots"."org_id" = $1 and "faq_snapshots"."status" = $2)')
    expect(q.params).toEqual([3, 'published'])
  })

  it('orders by publish time, falling back to generation time, newest first, and takes one', async () => {
    await getLatestFAQ(3)
    const order = argsOf('orderBy').map((o) => render(o).sql)
    expect(order).toEqual([
      'coalesce("faq_snapshots"."published_at", "faq_snapshots"."generated_at") desc',
      '"faq_snapshots"."id" desc',
    ])
    expect(argsOf('limit')).toEqual([1])
  })

  it('maps the row to the FAQSnapshot shape, including status and published_at', async () => {
    state.result = [row({ publishedAt: null })]
    await expect(getLatestFAQ(3)).resolves.toEqual({
      id: 7,
      week_start: '2026-11-16',
      week_end: '2026-11-22',
      content: '## Q\nA',
      ticket_count: 12,
      generated_at: '2026-11-23T10:00:00.000Z',
      status: 'published',
      published_at: null,
    })
  })

  it('returns null when the workspace has nothing published', async () => {
    await expect(getLatestFAQ(3)).resolves.toBeNull()
  })
})

describe('getFAQDraft', () => {
  it('only reads the draft of the given workspace', async () => {
    state.result = [row({ status: 'draft', publishedAt: null, publishedBy: null })]
    const draft = await getFAQDraft(5)
    const q = render(argsOf('where')[0])
    expect(q.sql).toBe('("faq_snapshots"."org_id" = $1 and "faq_snapshots"."status" = $2)')
    expect(q.params).toEqual([5, 'draft'])
    expect(argsOf('limit')).toEqual([1])
    expect(draft).toMatchObject({ id: 7, status: 'draft', published_at: null })
  })

  it('returns null when there is no draft', async () => {
    await expect(getFAQDraft(5)).resolves.toBeNull()
  })
})

describe('saveFAQDraft', () => {
  it('inserts a draft for the workspace', async () => {
    state.result = [row({ status: 'draft', publishedAt: null, publishedBy: null })]
    await saveFAQDraft('2026-11-16', '2026-11-22', 'body', 4, 3)
    expect(argsOf('insert')[0]).toBe(faqSnapshots)
    expect(argsOf('values')[0]).toEqual({
      orgId: 3,
      weekStart: '2026-11-16',
      weekEnd: '2026-11-22',
      content: 'body',
      ticketCount: 4,
      status: 'draft',
    })
  })

  it("replaces the workspace's existing draft through the draft-only conflict target", async () => {
    state.result = [row({ status: 'draft', publishedAt: null, publishedBy: null })]
    await saveFAQDraft('2026-11-16', '2026-11-22', 'body', 4, 3)
    const cfg = argsOf('onConflictDoUpdate')[0] as {
      target: unknown
      targetWhere: SQL
      set: Record<string, unknown>
    }
    // Matches uniq_faq_snapshots_org_draft: (org_id) WHERE status = 'draft'.
    expect(cfg.target).toBe(faqSnapshots.orgId)
    expect(render(cfg.targetWhere).sql).toBe("status = 'draft'")
    const { generatedAt, ...rest } = cfg.set
    expect(rest).toEqual({ weekStart: '2026-11-16', weekEnd: '2026-11-22', content: 'body', ticketCount: 4 })
    expect(render(generatedAt).sql).toBe('now()')
    // The upsert never changes status, org, or publish fields.
    expect(cfg.set).not.toHaveProperty('status')
    expect(cfg.set).not.toHaveProperty('orgId')
    expect(cfg.set).not.toHaveProperty('publishedAt')
    expect(cfg.set).not.toHaveProperty('publishedBy')
  })

  it('returns the saved row as a draft FAQSnapshot', async () => {
    state.result = [row({ id: 11, status: 'draft', publishedAt: null, publishedBy: null })]
    await expect(saveFAQDraft('a', 'b', 'c', 1, 3)).resolves.toMatchObject({
      id: 11,
      status: 'draft',
      published_at: null,
    })
    expect(methods()).toContain('returning')
  })
})

describe('publishFAQDraft', () => {
  it('marks the row published, recording who published it and when', async () => {
    state.result = [row()]
    const before = Date.now()
    await publishFAQDraft(7, 3, 9)
    const after = Date.now()
    expect(argsOf('update')[0]).toBe(faqSnapshots)
    const set = argsOf('set')[0] as Record<string, unknown>
    expect(set.status).toBe('published')
    expect(set.publishedBy).toBe(9)
    expect(typeof set.publishedAt).toBe('string')
    const ts = Date.parse(set.publishedAt as string)
    expect(ts).toBeGreaterThanOrEqual(before)
    expect(ts).toBeLessThanOrEqual(after)
  })

  it('only updates a draft with that id in that workspace', async () => {
    await publishFAQDraft(7, 3, 9)
    const q = render(argsOf('where')[0])
    expect(q.sql).toBe(
      '("faq_snapshots"."id" = $1 and "faq_snapshots"."org_id" = $2 and "faq_snapshots"."status" = $3)'
    )
    expect(q.params).toEqual([7, 3, 'draft'])
  })

  it('returns the published snapshot, or null when no draft matched', async () => {
    state.result = [row()]
    await expect(publishFAQDraft(7, 3, 9)).resolves.toMatchObject({
      id: 7,
      status: 'published',
      published_at: '2026-11-23T11:00:00.000Z',
    })
    state.calls = []
    state.result = []
    await expect(publishFAQDraft(7, 3, 9)).resolves.toBeNull()
  })
})

describe('discardFAQDraft', () => {
  it('only deletes a draft with that id in that workspace', async () => {
    state.result = [{ id: 7 }]
    await discardFAQDraft(7, 3)
    expect(argsOf('delete')[0]).toBe(faqSnapshots)
    const q = render(argsOf('where')[0])
    expect(q.sql).toBe(
      '("faq_snapshots"."id" = $1 and "faq_snapshots"."org_id" = $2 and "faq_snapshots"."status" = $3)'
    )
    expect(q.params).toEqual([7, 3, 'draft'])
  })

  it('returns true when a draft was deleted and false when none matched', async () => {
    state.result = [{ id: 7 }]
    await expect(discardFAQDraft(7, 3)).resolves.toBe(true)
    state.calls = []
    state.result = []
    await expect(discardFAQDraft(7, 3)).resolves.toBe(false)
  })
})

