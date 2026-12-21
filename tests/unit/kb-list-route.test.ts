import { describe, it, expect, vi, beforeEach } from 'vitest'

/**
 * GET /api/kb returns one page of articles with a cursor. Counts ride along on
 * the first page only, bad options and forged cursors are refused before any
 * query runs, and the workspace always comes from the session.
 */

type Access = { ok: true; orgId: number; userId: number; role: string } | { ok: false; error: string }

const h = vi.hoisted(() => ({
  member: { current: { role: 'owner' } as { role: string } | null },
  listArticlesPage: vi.fn(),
  countArticleReviewStates: vi.fn(),
  getListedArticle: vi.fn(),
}))

vi.mock('@/lib/auth/org', () => ({
  requireOrgAccess: vi.fn(async (): Promise<Access> => {
    if (!h.member.current) return { ok: false, error: 'Unauthorized' }
    return { ok: true, orgId: 7, userId: 3, role: h.member.current.role }
  }),
}))
vi.mock('@/lib/db/queries/kb-list', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/db/queries/kb-list')>()),
  listArticlesPage: h.listArticlesPage,
  countArticleReviewStates: h.countArticleReviewStates,
  getListedArticle: h.getListedArticle,
}))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

const COUNTS = { all: 3, current: 1, needs_review: 1, superseded: 1 }
const goodCursor = () => Buffer.from('2026-01-02T03:04:05.000Z|12', 'utf8').toString('base64')

const get = async (qs = '') => {
  const { GET } = await import('@/app/api/kb/route')
  return GET(new Request(`https://app.test/api/kb${qs}`))
}
const optionsPassed = () => h.listArticlesPage.mock.calls[0][1] as Record<string, unknown>

beforeEach(() => {
  vi.clearAllMocks()
  h.member.current = { role: 'owner' }
  h.listArticlesPage.mockResolvedValue({ articles: [{ id: 1, question: 'q' }], nextCursor: 'next-token' })
  h.countArticleReviewStates.mockResolvedValue(COUNTS)
})

describe('GET /api/kb paging', () => {
  it('returns the page, the next cursor and the counts on the first page', async () => {
    const res = await get()
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      articles: [{ id: 1, question: 'q', can_view_answers: true, can_supersede: true }],
      nextCursor: 'next-token',
      counts: COUNTS,
    })
  })

  it('uses the defaults when no options are given', async () => {
    await get()
    expect(optionsPassed()).toEqual({ limit: 50, cursor: undefined, sort: 'newest', reviewFilter: 'all', resolutionsOnly: false })
  })

  it('treats empty option values as absent', async () => {
    await get('?limit=&cursor=&sort=&review=&resolutions=')
    expect(optionsPassed()).toEqual({ limit: 50, cursor: undefined, sort: 'newest', reviewFilter: 'all', resolutionsOnly: false })
    expect(h.countArticleReviewStates).toHaveBeenCalled()
  })

  it.each([
    ['0', 1],
    ['-5', 1],
    ['1', 1],
    ['100', 100],
    ['500', 100],
    ['25', 25],
  ])('clamps limit=%s to %i', async (raw, expected) => {
    await get(`?limit=${raw}`)
    expect(optionsPassed().limit).toBe(expected)
  })

  it.each(['abc', '1.5', '1e3', '10x'])('rejects limit=%s', async (raw) => {
    const res = await get(`?limit=${raw}`)
    expect(res.status).toBe(400)
    expect(h.listArticlesPage).not.toHaveBeenCalled()
  })

  it('passes sort, review and resolutions through', async () => {
    await get('?sort=oldest&review=needs_review&resolutions=1')
    expect(optionsPassed()).toMatchObject({ sort: 'oldest', reviewFilter: 'needs_review', resolutionsOnly: true })
    expect(h.countArticleReviewStates).toHaveBeenCalledWith(7, { resolutionsOnly: true })
  })

  it('leaves resolutions-only off for any value other than 1', async () => {
    await get('?resolutions=true')
    expect(optionsPassed().resolutionsOnly).toBe(false)
  })

  it.each(['?sort=sideways', '?review=everything', '?sort=NEWEST'])('rejects %s', async (qs) => {
    const res = await get(qs)
    expect(res.status).toBe(400)
    expect(h.listArticlesPage).not.toHaveBeenCalled()
    expect(h.countArticleReviewStates).not.toHaveBeenCalled()
  })
})

describe('GET /api/kb cursors', () => {
  it('leaves counts off a page that was reached with a cursor', async () => {
    const res = await get(`?cursor=${encodeURIComponent(goodCursor())}`)
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body).not.toHaveProperty('counts')
    expect(body.nextCursor).toBe('next-token')
    expect(h.countArticleReviewStates).not.toHaveBeenCalled()
    expect(optionsPassed().cursor).toBe(goodCursor())
  })

  it.each(['not-base64!!', 'AAAA', Buffer.from('nonsense', 'utf8').toString('base64'), 'a'.repeat(300)])(
    'refuses the forged cursor %#, without querying and without echoing it back',
    async (cursor) => {
      const res = await get(`?cursor=${encodeURIComponent(cursor)}`)
      expect(res.status).toBe(400)
      expect(JSON.stringify(await res.json())).not.toContain(cursor)
      expect(h.listArticlesPage).not.toHaveBeenCalled()
      expect(h.countArticleReviewStates).not.toHaveBeenCalled()
    }
  )

  it('answers 400 when the query layer itself rejects the cursor', async () => {
    const { InvalidArticleCursorError } = await import('@/lib/db/queries/kb-list')
    h.listArticlesPage.mockRejectedValue(new InvalidArticleCursorError())
    const res = await get(`?cursor=${encodeURIComponent(goodCursor())}`)
    expect(res.status).toBe(400)
  })
})

describe('GET /api/kb access', () => {
  it('uses the workspace from access, never one from the query string', async () => {
    await get('?orgId=999&org_id=999&limit=10')
    expect(h.listArticlesPage.mock.calls[0][0]).toBe(7)
    expect(h.countArticleReviewStates.mock.calls[0][0]).toBe(7)
  })

  it('keeps the viewer flags on each article for a member', async () => {
    h.member.current = { role: 'member' }
    const body = await (await get()).json()
    expect(body.articles[0]).toMatchObject({ can_view_answers: false, can_supersede: false })
  })

  it('accepts the largest id the column can hold', async () => {
    h.getListedArticle.mockResolvedValue(null)
    const res = await get('?article=2147483647')
    expect(res.status).toBe(200)
    expect(h.getListedArticle).toHaveBeenCalledWith(7, 2147483647)
  })

  it('refuses a signed-out caller without querying', async () => {
    h.member.current = null
    expect((await get()).status).toBe(401)
    expect(h.listArticlesPage).not.toHaveBeenCalled()
    expect(h.countArticleReviewStates).not.toHaveBeenCalled()
  })

  it('answers 500 without leaking details when a query fails', async () => {
    h.listArticlesPage.mockRejectedValue(new Error('connection string postgres://secret'))
    const res = await get()
    expect(res.status).toBe(500)
    expect(JSON.stringify(await res.json())).not.toContain('postgres://')
  })
})

describe('GET /api/kb single article', () => {
  it('returns only the requested article, looked up in the caller workspace, without counts', async () => {
    h.getListedArticle.mockResolvedValue({ id: 42, question: 'q42' })
    const res = await get('?article=42&cursor=ignored&sort=oldest&review=superseded&resolutions=1')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      articles: [{ id: 42, question: 'q42', can_view_answers: true, can_supersede: true }],
      nextCursor: null,
    })
    expect(h.getListedArticle).toHaveBeenCalledWith(7, 42)
    expect(h.listArticlesPage).not.toHaveBeenCalled()
    expect(h.countArticleReviewStates).not.toHaveBeenCalled()
  })

  it('returns an empty list when the article is not in the workspace', async () => {
    h.getListedArticle.mockResolvedValue(null)
    const res = await get('?article=43')
    expect(await res.json()).toEqual({ articles: [], nextCursor: null })
  })

  it('keeps the viewer flags off for a member', async () => {
    h.member.current = { role: 'member' }
    h.getListedArticle.mockResolvedValue({ id: 5 })
    const body = await (await get('?article=5')).json()
    expect(body.articles[0]).toMatchObject({ can_view_answers: false, can_supersede: false })
  })

  it.each(['0', '-1', 'abc', '12345678901', '3000000000', '1.5', '07'])('refuses article=%s without querying', async (value) => {
    const res = await get(`?article=${value}`)
    expect(res.status).toBe(400)
    expect(JSON.stringify(await res.json())).not.toContain(value)
    expect(h.getListedArticle).not.toHaveBeenCalled()
  })

  it('refuses a signed-out caller without querying', async () => {
    h.member.current = null
    expect((await get('?article=1')).status).toBe(401)
    expect(h.getListedArticle).not.toHaveBeenCalled()
  })
})
