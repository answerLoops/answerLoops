import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

const h = vi.hoisted(() => ({
  role: 'owner' as 'owner' | 'admin' | 'member' | null,
  // Rows that exist, as [orgId, id].
  rows: [] as Array<[number, number]>,
  bulkCalls: [] as Array<{ orgId: number; kind: string; ids: number[] }>,
}))

vi.mock('@/lib/auth/org', () => ({
  requireOrgAccess: vi.fn(async (roles?: string[]) => {
    if (!h.role) return { ok: false, error: 'Unauthorized' }
    if (roles && !roles.includes(h.role)) return { ok: false, error: 'You do not have permission to do that.' }
    return { ok: true, orgId: 7, userId: 3, role: h.role }
  }),
}))
vi.mock('@/lib/db/queries/kb-bulk-delete', () => ({
  bulkDeleteKb: vi.fn(async (orgId: number, kind: string, ids: number[]) => {
    h.bulkCalls.push({ orgId, kind, ids })
    const before = h.rows.length
    h.rows = h.rows.filter(([o, id]) => !(o === orgId && ids.includes(id)))
    return before - h.rows.length
  }),
}))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

const post = (body: unknown) =>
  new NextRequest('https://app.test/api/kb/bulk-delete', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })

describe('POST /api/kb/bulk-delete', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    h.role = 'owner'
    h.bulkCalls = []
    h.rows = [[7, 1], [7, 2], [8, 3]]
  })

  it("deletes only the caller's workspace items and returns that count", async () => {
    const { POST } = await import('@/app/api/kb/bulk-delete/route')
    const res = await POST(post({ kind: 'article', ids: [1, 2, 3] }))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ deleted: 2 })
    expect(h.bulkCalls).toEqual([{ orgId: 7, kind: 'article', ids: [1, 2, 3] }])
    expect(h.rows).toEqual([[8, 3]])
  })

  it('passes the source kind through for an admin', async () => {
    h.role = 'admin'
    const { POST } = await import('@/app/api/kb/bulk-delete/route')
    const res = await POST(post({ kind: 'source', ids: [1] }))
    expect(res.status).toBe(200)
    expect(h.bulkCalls[0]).toMatchObject({ orgId: 7, kind: 'source' })
  })

  it('answers 403 to a member without running a query', async () => {
    h.role = 'member'
    const { POST } = await import('@/app/api/kb/bulk-delete/route')
    const res = await POST(post({ kind: 'article', ids: [1] }))
    expect(res.status).toBe(403)
    expect(h.bulkCalls).toEqual([])
  })

  it('answers 401 to a signed-out caller without running a query', async () => {
    h.role = null
    const { POST } = await import('@/app/api/kb/bulk-delete/route')
    const res = await POST(post({ kind: 'article', ids: [1] }))
    expect(res.status).toBe(401)
    expect(h.bulkCalls).toEqual([])
  })

  it('accepts the largest article id', async () => {
    const { POST } = await import('@/app/api/kb/bulk-delete/route')
    const res = await POST(post({ kind: 'article', ids: [2147483647] }))
    expect(res.status).toBe(200)
    expect(h.bulkCalls).toEqual([{ orgId: 7, kind: 'article', ids: [2147483647] }])
  })

  it('accepts exactly 500 ids', async () => {
    const { POST } = await import('@/app/api/kb/bulk-delete/route')
    const res = await POST(post({ kind: 'article', ids: Array.from({ length: 500 }, (_, i) => i + 1) }))
    expect(res.status).toBe(200)
  })

  it.each([
    ['501 ids', { kind: 'article', ids: Array.from({ length: 501 }, (_, i) => i + 1) }],
    ['no ids', { kind: 'article', ids: [] }],
    ['an unknown kind', { kind: 'ticket', ids: [1] }],
    ['a missing kind', { ids: [1] }],
    ['a non-integer id', { kind: 'article', ids: [1.5] }],
    ['a zero id', { kind: 'article', ids: [0] }],
    ['a string id', { kind: 'article', ids: ['1'] }],
    ['an id past the largest article id', { kind: 'article', ids: [2147483648] }],
  ])('answers 400 for %s without running a query', async (_name, body) => {
    const { POST } = await import('@/app/api/kb/bulk-delete/route')
    const res = await POST(post(body))
    expect(res.status).toBe(400)
    expect(h.bulkCalls).toEqual([])
  })

  it('answers 400 for a body that is not JSON', async () => {
    const { POST } = await import('@/app/api/kb/bulk-delete/route')
    const res = await POST(post('not json'))
    expect(res.status).toBe(400)
  })

  it('answers 500 with a generic message and logs when the query fails', async () => {
    const { bulkDeleteKb } = await import('@/lib/db/queries/kb-bulk-delete')
    const { logger } = await import('@/lib/logger')
    vi.mocked(bulkDeleteKb).mockRejectedValueOnce(new Error('connection reset'))
    const { POST } = await import('@/app/api/kb/bulk-delete/route')
    const res = await POST(post({ kind: 'article', ids: [1] }))
    expect(res.status).toBe(500)
    expect(await res.json()).toEqual({ error: 'Internal server error' })
    expect(logger.error).toHaveBeenCalledWith(
      'failed to bulk delete KB items',
      expect.objectContaining({ module: 'api/kb/bulk-delete' })
    )
  })
})
