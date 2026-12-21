import { describe, it, expect, vi, beforeEach } from 'vitest'

/**
 * GET /api/kb/sources returns one page of sources with a cursor. Totals ride
 * along on the first page only, bad options and cursors are refused with a 400,
 * and the workspace always comes from the session.
 */

type Access = { ok: true; orgId: number; userId: number; role: string } | { ok: false; error: string }

const h = vi.hoisted(() => ({
  signedIn: { current: true },
  listKBSourcesPage: vi.fn(),
  countKBSourceTotals: vi.fn(),
}))

vi.mock('@/lib/auth/org', () => ({
  requireOrgAccess: vi.fn(async (): Promise<Access> => {
    if (!h.signedIn.current) return { ok: false, error: 'Unauthorized' }
    return { ok: true, orgId: 7, userId: 3, role: 'member' }
  }),
}))
vi.mock('@/lib/db/queries/kb-sources', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/db/queries/kb-sources')>()),
  listKBSourcesPage: h.listKBSourcesPage,
  countKBSourceTotals: h.countKBSourceTotals,
}))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

const TOTALS = { sources: 120, chunks: 900 }

const get = async (qs = '') => {
  const { GET } = await import('@/app/api/kb/sources/route')
  return GET(new Request(`https://app.test/api/kb/sources${qs}`))
}
const optionsPassed = () => h.listKBSourcesPage.mock.calls[0][1] as Record<string, unknown>

beforeEach(() => {
  vi.clearAllMocks()
  h.signedIn.current = true
  h.listKBSourcesPage.mockResolvedValue({ sources: [{ id: 9, filename: 'a.md' }], nextCursor: '9' })
  h.countKBSourceTotals.mockResolvedValue(TOTALS)
})

describe('GET /api/kb/sources', () => {
  it('returns 401 when signed out', async () => {
    h.signedIn.current = false
    const res = await get()
    expect(res.status).toBe(401)
    expect(h.listKBSourcesPage).not.toHaveBeenCalled()
  })

  it('returns the page, the next cursor and the totals on the first page', async () => {
    const res = await get()
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ sources: [{ id: 9, filename: 'a.md' }], nextCursor: '9', totals: TOTALS })
    expect(h.listKBSourcesPage).toHaveBeenCalledWith(7, { limit: 50, cursor: undefined, fileType: undefined })
  })

  it('treats empty values as absent', async () => {
    await get('?limit=&cursor=&type=')
    expect(optionsPassed()).toEqual({ limit: 50, cursor: undefined, fileType: undefined })
    expect(h.countKBSourceTotals).toHaveBeenCalledTimes(1)
  })

  it('clamps the limit to 1..100', async () => {
    await get('?limit=500')
    expect(optionsPassed().limit).toBe(100)
    h.listKBSourcesPage.mockClear()
    await get('?limit=0')
    expect(optionsPassed().limit).toBe(1)
    h.listKBSourcesPage.mockClear()
    await get('?limit=-4')
    expect(optionsPassed().limit).toBe(1)
  })

  it('rejects a limit that is not a whole number', async () => {
    const res = await get('?limit=abc')
    expect(res.status).toBe(400)
    expect(h.listKBSourcesPage).not.toHaveBeenCalled()
  })

  it('leaves the totals off when a cursor is given and passes the cursor through', async () => {
    const res = await get('?cursor=40')
    expect(await res.json()).toEqual({ sources: [{ id: 9, filename: 'a.md' }], nextCursor: '9' })
    expect(h.countKBSourceTotals).not.toHaveBeenCalled()
    expect(optionsPassed().cursor).toBe('40')
  })

  it('answers 400 when the cursor is not valid', async () => {
    const { InvalidCursorError } = await import('@/lib/db/queries/kb-sources')
    h.listKBSourcesPage.mockRejectedValue(new InvalidCursorError())
    const res = await get('?cursor=nope')
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'Invalid page cursor.' })
  })

  it('passes the type filter through as a list of file types', async () => {
    await get('?type=notion&limit=1')
    expect(optionsPassed()).toEqual({ limit: 1, cursor: undefined, fileType: ['notion'] })
  })

  it('passes several types, repeated or comma separated, as one list', async () => {
    await get('?type=pdf&type=md&limit=5')
    expect(optionsPassed()).toEqual({ limit: 5, cursor: undefined, fileType: ['pdf', 'md'] })
    h.listKBSourcesPage.mockClear()
    await get('?type=github,github-discussion,github')
    expect(optionsPassed().fileType).toEqual(['github', 'github-discussion'])
  })

  it('rejects an unknown file type, alone or in a list', async () => {
    for (const q of ['?type=exe', '?type=pdf,exe', `?type=${'x'.repeat(41)}`]) {
      const res = await get(q)
      expect(res.status, q).toBe(400)
    }
    expect(h.listKBSourcesPage).not.toHaveBeenCalled()
  })

  it('leaves the totals off a type-filtered first page', async () => {
    const res = await get('?type=notion&limit=1')
    expect(await res.json()).toEqual({ sources: [{ id: 9, filename: 'a.md' }], nextCursor: '9' })
    expect(h.countKBSourceTotals).not.toHaveBeenCalled()
  })

  it('answers 500 when the query fails', async () => {
    h.listKBSourcesPage.mockRejectedValue(new Error('db down'))
    const res = await get()
    expect(res.status).toBe(500)
  })
})
