import { describe, it, expect, vi, beforeEach } from 'vitest'

/**
 * A generated FAQ is a draft until an owner or admin publishes it. These tests
 * drive the FAQ routes with a fake session whose role is checked the same way
 * requireOrgAccess checks it, so a route that forgets to pass the allowed roles
 * fails here.
 */

const h = vi.hoisted(() => ({
  signedIn: true,
  role: 'owner' as 'owner' | 'admin' | 'member',
  getLatestFAQ: vi.fn(),
  getFAQDraft: vi.fn(),
  saveFAQDraft: vi.fn(),
  publishFAQDraft: vi.fn(),
  discardFAQDraft: vi.fn(),
  getResolvedTicketsThisWeek: vi.fn(),
  generateFAQ: vi.fn(),
}))

vi.mock('@/lib/auth/org', () => ({
  requireOrgAccess: async (allowed?: readonly string[]) => {
    if (!h.signedIn) return { ok: false, error: 'Unauthorized' }
    if (allowed && !allowed.includes(h.role)) return { ok: false, error: 'You do not have permission to do that.' }
    return { ok: true, orgId: 5, userId: 9, role: h.role, userName: 'Sam' }
  },
}))
vi.mock('@/lib/db/queries/faq', () => ({
  getLatestFAQ: h.getLatestFAQ,
  getFAQDraft: h.getFAQDraft,
  saveFAQDraft: h.saveFAQDraft,
  publishFAQDraft: h.publishFAQDraft,
  discardFAQDraft: h.discardFAQDraft,
  getResolvedTicketsThisWeek: h.getResolvedTicketsThisWeek,
}))
vi.mock('@/lib/ai/faq-generator', () => ({ generateFAQ: h.generateFAQ }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))

const draft = { id: 41, content: '# FAQ draft', status: 'draft' }
const live = { id: 40, content: '# FAQ live', status: 'published' }
const params = (id: string) => ({ params: Promise.resolve({ id }) })
const req = (method = 'GET') => new Request('https://app.test/api/faq', { method })

beforeEach(() => {
  vi.clearAllMocks()
  h.signedIn = true
  h.role = 'owner'
  h.getLatestFAQ.mockResolvedValue(live)
  h.getFAQDraft.mockResolvedValue(draft)
  h.getResolvedTicketsThisWeek.mockResolvedValue([{ id: 1 }, { id: 2 }])
  h.generateFAQ.mockResolvedValue('# FAQ generated')
  h.saveFAQDraft.mockResolvedValue({ id: 42 })
  h.publishFAQDraft.mockResolvedValue({ ...draft, status: 'published' })
  h.discardFAQDraft.mockResolvedValue(true)
})

describe('GET /api/faq', () => {
  it('returns the live FAQ and the draft, and says who may manage them', async () => {
    const { GET } = await import('@/app/api/faq/route')
    h.role = 'member'
    const member = await (await GET(req())).json()
    expect(member).toEqual({ live, draft, can_manage: false })

    h.role = 'admin'
    expect((await (await GET(req())).json()).can_manage).toBe(true)
    expect(h.getLatestFAQ).toHaveBeenCalledWith(5)
    expect(h.getFAQDraft).toHaveBeenCalledWith(5)
  })

  it('is 401 when signed out', async () => {
    const { GET } = await import('@/app/api/faq/route')
    h.signedIn = false
    expect((await GET(req())).status).toBe(401)
  })
})

describe('POST /api/faq/generate', () => {
  it('saves the generated FAQ as a draft in the caller org, and publishes nothing', async () => {
    const { POST } = await import('@/app/api/faq/generate/route')
    const res = await POST(req('POST'))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true, draft_id: 42, ticket_count: 2 })
    expect(h.saveFAQDraft).toHaveBeenCalledWith(expect.any(String), expect.any(String), '# FAQ generated', 2, 5)
    expect(h.publishFAQDraft).not.toHaveBeenCalled()
  })

  it('refuses members with 403 before reading any tickets', async () => {
    const { POST } = await import('@/app/api/faq/generate/route')
    h.role = 'member'
    expect((await POST(req('POST'))).status).toBe(403)
    expect(h.getResolvedTicketsThisWeek).not.toHaveBeenCalled()
    expect(h.generateFAQ).not.toHaveBeenCalled()
    expect(h.saveFAQDraft).not.toHaveBeenCalled()
  })
})

describe('POST /api/faq/drafts/[id]/publish', () => {
  it('publishes the draft in the caller org as the caller', async () => {
    const { POST } = await import('@/app/api/faq/drafts/[id]/publish/route')
    h.role = 'admin'
    const res = await POST(req('POST'), params('41'))
    expect(res.status).toBe(200)
    expect(h.publishFAQDraft).toHaveBeenCalledWith(41, 5, 9)
  })

  it('refuses members with 403', async () => {
    const { POST } = await import('@/app/api/faq/drafts/[id]/publish/route')
    h.role = 'member'
    expect((await POST(req('POST'), params('41'))).status).toBe(403)
    expect(h.publishFAQDraft).not.toHaveBeenCalled()
  })

  it('is 404 when the draft is no longer waiting', async () => {
    const { POST } = await import('@/app/api/faq/drafts/[id]/publish/route')
    h.publishFAQDraft.mockResolvedValue(null)
    expect((await POST(req('POST'), params('41'))).status).toBe(404)
  })

  it('is 400 for an id that is not a positive whole number', async () => {
    const { POST } = await import('@/app/api/faq/drafts/[id]/publish/route')
    for (const id of ['abc', '0', '-1', '1.5']) {
      expect((await POST(req('POST'), params(id))).status).toBe(400)
    }
    expect(h.publishFAQDraft).not.toHaveBeenCalled()
  })
})

describe('DELETE /api/faq/drafts/[id]', () => {
  it('discards the draft in the caller org', async () => {
    const { DELETE } = await import('@/app/api/faq/drafts/[id]/route')
    expect((await DELETE(req('DELETE'), params('41'))).status).toBe(200)
    expect(h.discardFAQDraft).toHaveBeenCalledWith(41, 5)
  })

  it('refuses members with 403', async () => {
    const { DELETE } = await import('@/app/api/faq/drafts/[id]/route')
    h.role = 'member'
    expect((await DELETE(req('DELETE'), params('41'))).status).toBe(403)
    expect(h.discardFAQDraft).not.toHaveBeenCalled()
  })

  it('is 404 when the draft is no longer waiting', async () => {
    const { DELETE } = await import('@/app/api/faq/drafts/[id]/route')
    h.discardFAQDraft.mockResolvedValue(false)
    expect((await DELETE(req('DELETE'), params('41'))).status).toBe(404)
  })
})
