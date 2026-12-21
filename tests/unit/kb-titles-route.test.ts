import { describe, it, expect, vi, beforeEach } from 'vitest'

const h = vi.hoisted(() => ({
  requireOrgAccess: vi.fn(),
  searchArticleTitles: vi.fn(),
  rateLimitShared: vi.fn(),
}))

vi.mock('@/lib/auth/org', () => ({ requireOrgAccess: h.requireOrgAccess }))
vi.mock('@/lib/db/queries/kb-list', () => ({ searchArticleTitles: h.searchArticleTitles }))
vi.mock('@/lib/ratelimit', () => ({ rateLimitShared: h.rateLimitShared }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

const req = (q?: string) =>
  new Request(`https://app.test/api/kb/titles${q === undefined ? '' : `?q=${encodeURIComponent(q)}`}`)

beforeEach(() => {
  vi.clearAllMocks()
  h.requireOrgAccess.mockResolvedValue({ ok: true, orgId: 42, userId: 1, role: 'member' })
  h.rateLimitShared.mockResolvedValue({ ok: true })
  h.searchArticleTitles.mockResolvedValue([{ id: 9, question: 'How do refunds work?' }])
})

describe('GET /api/kb/titles', () => {
  it('returns 401 without a session and runs no search', async () => {
    h.requireOrgAccess.mockResolvedValue({ ok: false, error: 'Unauthorized' })
    const { GET } = await import('@/app/api/kb/titles/route')
    const res = await GET(req('refund'))
    expect(res.status).toBe(401)
    expect(h.searchArticleTitles).not.toHaveBeenCalled()
  })

  it('does not restrict by role', async () => {
    const { GET } = await import('@/app/api/kb/titles/route')
    await GET(req('refund'))
    expect(h.requireOrgAccess).toHaveBeenCalledWith()
  })

  it.each([
    ['one character', 'a'],
    ['one character after trimming', '  a  '],
    ['missing', undefined],
    ['201 characters', 'a'.repeat(201)],
  ])('rejects text that is %s with 400 and no echo', async (_name, q) => {
    const { GET } = await import('@/app/api/kb/titles/route')
    const res = await GET(req(q))
    expect(res.status).toBe(400)
    const body = await res.json()
    expect(typeof body.error).toBe('string')
    if (q && q.trim().length > 10) expect(body.error).not.toContain(q.trim())
    expect(h.searchArticleTitles).not.toHaveBeenCalled()
  })

  it('accepts text at both length limits', async () => {
    const { GET } = await import('@/app/api/kb/titles/route')
    expect((await GET(req('ab'))).status).toBe(200)
    expect((await GET(req('a'.repeat(200)))).status).toBe(200)
  })

  it('searches the caller org with the trimmed text and returns the titles', async () => {
    const { GET } = await import('@/app/api/kb/titles/route')
    const res = await GET(req('  refund  '))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ titles: [{ id: 9, question: 'How do refunds work?' }] })
    expect(h.searchArticleTitles).toHaveBeenCalledWith(42, 'refund')
  })

  it('returns 429 when the org is over its rate limit', async () => {
    h.rateLimitShared.mockResolvedValue({ ok: false })
    const { GET } = await import('@/app/api/kb/titles/route')
    const res = await GET(req('refund'))
    expect(res.status).toBe(429)
    expect(h.searchArticleTitles).not.toHaveBeenCalled()
  })

  it('returns 500 when the search fails', async () => {
    h.searchArticleTitles.mockRejectedValue(new Error('db down'))
    const { GET } = await import('@/app/api/kb/titles/route')
    expect((await GET(req('refund'))).status).toBe(500)
  })
})
