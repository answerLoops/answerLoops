import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'
import { MAX_ARTICLES_PER_ORG } from '@/lib/kb/limits'

/**
 * app/api/kb/review — the review queue for unseen questions. Both routes are
 * org-scoped, Pro-gated, and only owners/admins can publish or dismiss items.
 */

const h = vi.hoisted(() => ({
  requireOrgAccess: vi.fn(),
  orgHasFeature: vi.fn(),
  countReviewItems: vi.fn(),
  listReviewItems: vi.fn(),
  approveReviewItem: vi.fn(),
  rejectReviewItem: vi.fn(),
  reopenReviewItem: vi.fn(),
  countArticles: vi.fn(),
  embedText: vi.fn(),
  rateLimitShared: vi.fn(),
  saveReviewContext: vi.fn(),
  draftAnswerFromContext: vi.fn(),
}))

vi.mock('@/lib/auth/org', () => ({ requireOrgAccess: h.requireOrgAccess }))
vi.mock('@/lib/billing/entitlements-server', () => ({ orgHasFeature: h.orgHasFeature }))
vi.mock('@/lib/db/queries/kb-review', () => ({
  MAX_PENDING_REVIEW_ITEMS: 500,
  countReviewItems: h.countReviewItems,
  listReviewItems: h.listReviewItems,
  approveReviewItem: h.approveReviewItem,
  rejectReviewItem: h.rejectReviewItem,
  reopenReviewItem: h.reopenReviewItem,
  saveReviewContext: h.saveReviewContext,
}))
vi.mock('@/lib/kb/draft-from-context', () => ({ draftAnswerFromContext: h.draftAnswerFromContext }))
vi.mock('@/lib/db/queries/kb', () => ({ countArticles: h.countArticles }))
vi.mock('@/lib/ai/embed', () => ({ embedTextWithModel: async (text: string, orgId?: number) => ({ embedding: await h.embedText(text, orgId), model: 'test-embedding' }) }))
vi.mock('@/lib/ratelimit', () => ({ rateLimitShared: h.rateLimitShared }))

const counts = { pending: 2, approved: 1, rejected: 0 }
const ctx = (id = '5') => ({ params: Promise.resolve({ id }) })
const getReq = (qs = '') => new NextRequest(`https://app.test/api/kb/review${qs}`)
const patchReq = (body: unknown) =>
  new NextRequest('https://app.test/api/kb/review/5', {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
const approve = { action: 'approve', question: 'How do I reset my password?', answer: 'Use the reset link on the sign-in page.' }

// Load these once while the file is collected. Cold-loading them can take
// several seconds on a busy machine, and inside the first test that load
// counts against the test's 5s timeout. Later imports in this file reuse the
// packages loaded here.
await import('@/app/api/kb/review/route')
await import('@/app/api/kb/review/[id]/route')
await import('@/lib/db/queries/kb-article-cap')
await import('@/lib/ai/errors')

beforeEach(() => {
  vi.clearAllMocks()
  h.requireOrgAccess.mockResolvedValue({ ok: true, orgId: 7, userId: 3, role: 'admin' })
  h.orgHasFeature.mockResolvedValue(true)
  h.countReviewItems.mockResolvedValue(counts)
  h.listReviewItems.mockResolvedValue([])
  h.countArticles.mockResolvedValue(10)
  h.embedText.mockResolvedValue([0.1, 0.2])
  h.rateLimitShared.mockResolvedValue({ ok: true })
  h.approveReviewItem.mockResolvedValue({ ok: true, articleId: 42 })
  h.rejectReviewItem.mockResolvedValue({ ok: true })
  h.reopenReviewItem.mockResolvedValue({ ok: true })
  h.saveReviewContext.mockResolvedValue({ ok: true })
  h.draftAnswerFromContext.mockResolvedValue('Refunds arrive within 5 days.')
})

describe('GET /api/kb/review', () => {
  it('401s and reads nothing without org access', async () => {
    h.requireOrgAccess.mockResolvedValue({ ok: false, error: 'Unauthorized' })
    const { GET } = await import('@/app/api/kb/review/route')
    const res = await GET(getReq())
    expect(res.status).toBe(401)
    expect(h.countReviewItems).not.toHaveBeenCalled()
    expect(h.listReviewItems).not.toHaveBeenCalled()
  })

  it('403s and reads nothing for a member who is not an owner or admin', async () => {
    h.requireOrgAccess.mockResolvedValue({ ok: false, error: 'You do not have permission to do that.' })
    const { GET } = await import('@/app/api/kb/review/route')
    const res = await GET(getReq())
    expect(res.status).toBe(403)
    expect(h.requireOrgAccess).toHaveBeenCalledWith(['owner', 'admin'])
    expect(h.countReviewItems).not.toHaveBeenCalled()
    expect(h.listReviewItems).not.toHaveBeenCalled()
  })

  it('reports full when the pending queue is at its ceiling', async () => {
    h.countReviewItems.mockResolvedValue({ pending: 500, approved: 0, rejected: 0 })
    const { GET } = await import('@/app/api/kb/review/route')
    expect(await (await GET(getReq())).json()).toMatchObject({ full: true })
    h.countReviewItems.mockResolvedValue({ pending: 499, approved: 0, rejected: 0 })
    expect(await (await GET(getReq())).json()).toMatchObject({ full: false })
  })

  it('402s with the required plan, and reads nothing, when the plan lacks the feature', async () => {
    h.orgHasFeature.mockResolvedValue(false)
    const { GET } = await import('@/app/api/kb/review/route')
    const res = await GET(getReq())
    expect(res.status).toBe(402)
    expect(await res.json()).toMatchObject({ locked: true, requiredPlan: 'pro' })
    expect(h.orgHasFeature).toHaveBeenCalledWith(7, 'kb_review_queue')
    expect(h.listReviewItems).not.toHaveBeenCalled()
  })

  it("lists the caller's own org's pending items by default, with counts", async () => {
    h.listReviewItems.mockResolvedValue([{ id: 1, question: 'q' }])
    const { GET } = await import('@/app/api/kb/review/route')
    const res = await GET(getReq())
    expect(res.status).toBe(200)
    expect(h.listReviewItems).toHaveBeenCalledWith(7, 'pending', 100)
    expect(h.countReviewItems).toHaveBeenCalledWith(7)
    expect(await res.json()).toEqual({ counts, items: [{ id: 1, question: 'q' }], full: false })
  })

  it('honours the status filter and clamps limit to its ceiling', async () => {
    const { GET } = await import('@/app/api/kb/review/route')
    await GET(getReq('?status=rejected&limit=9999'))
    expect(h.listReviewItems).toHaveBeenCalledWith(7, 'rejected', 200)
  })

  it('limit=0 returns counts without loading any items', async () => {
    const { GET } = await import('@/app/api/kb/review/route')
    const res = await GET(getReq('?limit=0'))
    expect(h.listReviewItems).not.toHaveBeenCalled()
    expect(await res.json()).toEqual({ counts, items: [], full: false })
  })

  it('400s on an unknown status', async () => {
    const { GET } = await import('@/app/api/kb/review/route')
    const res = await GET(getReq('?status=all'))
    expect(res.status).toBe(400)
    expect(h.listReviewItems).not.toHaveBeenCalled()
  })

  it('500s with a generic message when the read fails', async () => {
    h.countReviewItems.mockRejectedValue(new Error('db down'))
    const { GET } = await import('@/app/api/kb/review/route')
    const res = await GET(getReq())
    expect(res.status).toBe(500)
    expect(JSON.stringify(await res.json())).not.toContain('db down')
  })
})

describe('PATCH /api/kb/review/[id]', () => {
  it('requires an owner or admin', async () => {
    const { PATCH } = await import('@/app/api/kb/review/[id]/route')
    await PATCH(patchReq(approve), ctx())
    expect(h.requireOrgAccess).toHaveBeenCalledWith(['owner', 'admin'])
  })

  it('401s an unauthenticated caller and 403s a member', async () => {
    const { PATCH } = await import('@/app/api/kb/review/[id]/route')
    h.requireOrgAccess.mockResolvedValue({ ok: false, error: 'Unauthorized' })
    expect((await PATCH(patchReq(approve), ctx())).status).toBe(401)
    h.requireOrgAccess.mockResolvedValue({ ok: false, error: 'You do not have permission to do that.' })
    expect((await PATCH(patchReq(approve), ctx())).status).toBe(403)
    expect(h.approveReviewItem).not.toHaveBeenCalled()
  })

  it('402s when the plan lacks the feature', async () => {
    h.orgHasFeature.mockResolvedValue(false)
    const { PATCH } = await import('@/app/api/kb/review/[id]/route')
    const res = await PATCH(patchReq(approve), ctx())
    expect(res.status).toBe(402)
    expect(h.approveReviewItem).not.toHaveBeenCalled()
  })

  it('400s on a bad id, an unknown action, and an approve with no answer', async () => {
    const { PATCH } = await import('@/app/api/kb/review/[id]/route')
    expect((await PATCH(patchReq(approve), ctx('abc'))).status).toBe(400)
    expect((await PATCH(patchReq({ action: 'delete' }), ctx())).status).toBe(400)
    const noAnswer = await PATCH(patchReq({ ...approve, answer: '   ' }), ctx())
    expect(noAnswer.status).toBe(400)
    expect((await noAnswer.json()).error).toMatch(/answer/i)
    expect(h.approveReviewItem).not.toHaveBeenCalled()
    expect(h.embedText).not.toHaveBeenCalled()
  })

  it('approving embeds the EDITED text and publishes it for the caller org and user', async () => {
    const { PATCH } = await import('@/app/api/kb/review/[id]/route')
    const res = await PATCH(patchReq(approve), ctx())
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true, articleId: 42 })
    expect(h.embedText).toHaveBeenCalledWith(`${approve.question}\n\n${approve.answer}`, 7)
    expect(h.approveReviewItem).toHaveBeenCalledWith(
      { id: 5, question: approve.question, answer: approve.answer, embedding: [0.1, 0.2], model: 'test-embedding', reviewedBy: 3, cap: MAX_ARTICLES_PER_ORG },
      7
    )
  })

  it('refuses to approve into a full knowledge base', async () => {
    h.countArticles.mockResolvedValue(MAX_ARTICLES_PER_ORG)
    const { PATCH } = await import('@/app/api/kb/review/[id]/route')
    const res = await PATCH(patchReq(approve), ctx())
    expect(res.status).toBe(400)
    expect(h.approveReviewItem).not.toHaveBeenCalled()
  })

  it('answers 400 with the full message when the write itself is refused at the limit', async () => {
    const { ArticleCapReachedError } = await import('@/lib/db/queries/kb-article-cap')
    h.approveReviewItem.mockRejectedValue(new ArticleCapReachedError())
    const { PATCH } = await import('@/app/api/kb/review/[id]/route')
    const res = await PATCH(patchReq(approve), ctx())
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: `Knowledge base is full (${MAX_ARTICLES_PER_ORG.toLocaleString('en-US')} articles). Delete some before approving more.` })
  })

  it('still answers 500 for any other failure while approving', async () => {
    h.approveReviewItem.mockRejectedValue(new Error('db down'))
    const { PATCH } = await import('@/app/api/kb/review/[id]/route')
    const res = await PATCH(patchReq(approve), ctx())
    expect(res.status).toBe(500)
  })

  it('passes the per-org article limit to approveReviewItem', async () => {
    const { PATCH } = await import('@/app/api/kb/review/[id]/route')
    await PATCH(patchReq(approve), ctx())
    expect(h.approveReviewItem.mock.calls[0][0]).toMatchObject({ cap: MAX_ARTICLES_PER_ORG })
  })

  it('429s when approvals are rate limited, before spending an embedding', async () => {
    h.rateLimitShared.mockResolvedValue({ ok: false })
    const { PATCH } = await import('@/app/api/kb/review/[id]/route')
    const res = await PATCH(patchReq(approve), ctx())
    expect(res.status).toBe(429)
    expect(h.embedText).not.toHaveBeenCalled()
  })

  it('502s without publishing when the embedding fails', async () => {
    h.embedText.mockRejectedValue(new Error('provider down'))
    const { PATCH } = await import('@/app/api/kb/review/[id]/route')
    const res = await PATCH(patchReq(approve), ctx())
    expect(res.status).toBe(502)
    expect(h.approveReviewItem).not.toHaveBeenCalled()
  })

  it('explains, with a 400, when knowledge-base processing is used up, and publishes nothing', async () => {
    const { PlatformBudgetExhaustedError } = await import('@/lib/ai/errors')
    const err = new PlatformBudgetExhaustedError(7, 'embedding', 'plan')
    h.embedText.mockRejectedValue(err)
    const { PATCH } = await import('@/app/api/kb/review/[id]/route')
    const res = await PATCH(patchReq(approve), ctx())
    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe(err.userMessage)
    expect(h.approveReviewItem).not.toHaveBeenCalled()
  })

  it('409s when the item was already reviewed and 404s when it does not exist in this org', async () => {
    const { PATCH } = await import('@/app/api/kb/review/[id]/route')
    h.approveReviewItem.mockResolvedValue({ ok: false, reason: 'not_pending' })
    expect((await PATCH(patchReq(approve), ctx())).status).toBe(409)
    h.approveReviewItem.mockResolvedValue({ ok: false, reason: 'not_found' })
    expect((await PATCH(patchReq(approve), ctx())).status).toBe(404)
  })

  it('reject and reopen go through the org-scoped transitions without embedding anything', async () => {
    const { PATCH } = await import('@/app/api/kb/review/[id]/route')
    expect((await PATCH(patchReq({ action: 'reject' }), ctx())).status).toBe(200)
    expect(h.rejectReviewItem).toHaveBeenCalledWith(5, 7, 3)
    expect((await PATCH(patchReq({ action: 'reopen' }), ctx())).status).toBe(200)
    expect(h.reopenReviewItem).toHaveBeenCalledWith(5, 7, 3)
    expect(h.embedText).not.toHaveBeenCalled()
  })

  it('409s a reject of an item that is no longer pending', async () => {
    h.rejectReviewItem.mockResolvedValue({ ok: false, reason: 'not_pending' })
    const { PATCH } = await import('@/app/api/kb/review/[id]/route')
    expect((await PATCH(patchReq({ action: 'reject' }), ctx())).status).toBe(409)
  })
})

const draft = { action: 'draft', question: 'How long do refunds take?', context: 'Refunds take 5 days.' }
const saveContext = { action: 'save_context', context: 'Refunds take 5 days.' }

async function patch(body: unknown) {
  const { PATCH } = await import('@/app/api/kb/review/[id]/route')
  return PATCH(patchReq(body), ctx())
}

function expectNothingWrittenOrSpent() {
  expect(h.saveReviewContext).not.toHaveBeenCalled()
  expect(h.draftAnswerFromContext).not.toHaveBeenCalled()
  expect(h.approveReviewItem).not.toHaveBeenCalled()
  expect(h.embedText).not.toHaveBeenCalled()
}

describe.each([
  ['save_context', saveContext],
  ['draft', draft],
])('PATCH %s access', (_name, body) => {
  it.each([
    ['Unauthorized', 401],
    ['You do not have permission to do that.', 403],
  ])('refuses "%s" with %i before touching anything', async (error, status) => {
    h.requireOrgAccess.mockResolvedValue({ ok: false, error })
    expect((await patch(body)).status).toBe(status)
    expect(h.requireOrgAccess).toHaveBeenCalledWith(['owner', 'admin'])
    expectNothingWrittenOrSpent()
  })

  it('402s before touching anything when the plan lacks the feature', async () => {
    h.orgHasFeature.mockResolvedValue(false)
    const res = await patch(body)
    expect(res.status).toBe(402)
    expect(await res.json()).toMatchObject({ locked: true, requiredPlan: 'pro' })
    expectNothingWrittenOrSpent()
  })
})

describe('PATCH context validation', () => {
  it.each([
    ['save_context without context', { action: 'save_context' }],
    ['save_context with a non-string', { action: 'save_context', context: 5 }],
    ['save_context over the limit', { action: 'save_context', context: 'a'.repeat(8001) }],
    ['draft without context', { action: 'draft', question: 'q?' }],
    ['draft with blank context', { ...draft, context: '   ' }],
    ['draft over the limit', { ...draft, context: 'a'.repeat(8001) }],
    ['draft with a blank question', { ...draft, question: '  ' }],
    ['draft with a long question', { ...draft, question: 'q'.repeat(501) }],
    ['approve over the context limit', { ...approve, context: 'a'.repeat(8001) }],
    ['approve with null context', { ...approve, context: null }],
    ['approve over the answer limit', { ...approve, answer: 'a'.repeat(8001) }],
  ])('400s on %s', async (_name, body) => {
    expect((await patch(body)).status).toBe(400)
    expectNothingWrittenOrSpent()
    expect(h.rateLimitShared).not.toHaveBeenCalled()
  })

  it('says why', async () => {
    expect(await (await patch({ ...draft, context: ' ' })).json()).toEqual({ error: 'Add some context first' })
    expect(await (await patch({ action: 'save_context', context: 'a'.repeat(8001) })).json()).toEqual({ error: 'Context is too long' })
  })

  it('accepts context at exactly the limit, measured after trimming', async () => {
    const atLimit = 'a'.repeat(8000)
    expect((await patch({ action: 'save_context', context: `  ${atLimit}  ` })).status).toBe(200)
    expect(h.saveReviewContext).toHaveBeenCalledWith(5, 7, atLimit)
  })
})

describe('PATCH save_context', () => {
  it('saves the trimmed context for the caller org, without drafting or publishing', async () => {
    const res = await patch({ action: 'save_context', context: '  Refunds take 5 days.  ' })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true })
    expect(h.saveReviewContext).toHaveBeenCalledWith(5, 7, 'Refunds take 5 days.')
    expect(h.draftAnswerFromContext).not.toHaveBeenCalled()
    expect(h.approveReviewItem).not.toHaveBeenCalled()
    expect(h.embedText).not.toHaveBeenCalled()
  })

  it('passes blank text through so it clears the context', async () => {
    expect((await patch({ action: 'save_context', context: '   ' })).status).toBe(200)
    expect(h.saveReviewContext).toHaveBeenCalledWith(5, 7, '')
  })

  it.each([
    ['not_found', 404],
    ['not_pending', 409],
  ])('maps %s to %i', async (reason, status) => {
    h.saveReviewContext.mockResolvedValue({ ok: false, reason })
    expect((await patch(saveContext)).status).toBe(status)
  })
})

describe('PATCH draft', () => {
  it('saves the context first, then returns the draft for this org', async () => {
    const res = await patch(draft)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true, answer: 'Refunds arrive within 5 days.' })
    expect(h.saveReviewContext).toHaveBeenCalledWith(5, 7, draft.context)
    expect(h.draftAnswerFromContext).toHaveBeenCalledWith(draft.question, draft.context, 7)
    expect(h.saveReviewContext.mock.invocationCallOrder[0]).toBeLessThan(h.draftAnswerFromContext.mock.invocationCallOrder[0])
  })

  it('never publishes: no embedding, no approval, no state change', async () => {
    await patch(draft)
    expect(h.embedText).not.toHaveBeenCalled()
    expect(h.approveReviewItem).not.toHaveBeenCalled()
    expect(h.rejectReviewItem).not.toHaveBeenCalled()
    expect(h.reopenReviewItem).not.toHaveBeenCalled()
  })

  it('is rate limited per org, on its own bucket', async () => {
    await patch(draft)
    expect(h.rateLimitShared).toHaveBeenCalledTimes(1)
    expect(h.rateLimitShared).toHaveBeenCalledWith('kb-review-draft:7', 30, 600_000)
  })

  it('429s when rate limited, without calling the model', async () => {
    h.rateLimitShared.mockResolvedValue({ ok: false })
    const res = await patch(draft)
    expect(res.status).toBe(429)
    expect((await res.json()).error).toMatch(/too many drafts/i)
    expect(h.draftAnswerFromContext).not.toHaveBeenCalled()
  })

  it.each([
    ['not_found', 404],
    ['not_pending', 409],
  ])('answers %s with %i and never calls the model', async (reason, status) => {
    h.saveReviewContext.mockResolvedValue({ ok: false, reason })
    expect((await patch(draft)).status).toBe(status)
    expect(h.draftAnswerFromContext).not.toHaveBeenCalled()
  })

  it('500s and never calls the model when saving the context fails', async () => {
    h.saveReviewContext.mockRejectedValue(new Error('db down'))
    expect((await patch(draft)).status).toBe(500)
    expect(h.draftAnswerFromContext).not.toHaveBeenCalled()
  })

  it('422s when the context does not answer the question', async () => {
    h.draftAnswerFromContext.mockResolvedValue(null)
    const res = await patch(draft)
    expect(res.status).toBe(422)
    const body = await res.json()
    expect(body.error).toMatch(/does not answer this question/i)
    expect(body).not.toHaveProperty('answer')
  })

  it('400s with setup guidance when there is no AI provider', async () => {
    const { NoAIProviderConfiguredError } = await import('@/lib/ai/errors')
    h.draftAnswerFromContext.mockRejectedValue(new NoAIProviderConfiguredError(7))
    const res = await patch(draft)
    expect(res.status).toBe(400)
    expect((await res.json()).error).toMatch(/no ai provider is set up.*draft again/i)
  })

  it('400s with the limit message when included usage is used up', async () => {
    const { PlatformBudgetExhaustedError } = await import('@/lib/ai/errors')
    const err = new PlatformBudgetExhaustedError(7, 'chat', 'plan')
    h.draftAnswerFromContext.mockRejectedValue(err)
    const res = await patch(draft)
    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe(err.userMessage)
  })

  it('502s with a generic message on any other model failure', async () => {
    h.draftAnswerFromContext.mockRejectedValue(new Error('upstream exploded'))
    const res = await patch(draft)
    expect(res.status).toBe(502)
    expect(await res.json()).toEqual({ error: 'Could not draft an answer. Try again.' })
    expect(h.approveReviewItem).not.toHaveBeenCalled()
  })
})

describe('PATCH approve with context', () => {
  it('passes no context when the request omits it', async () => {
    await patch(approve)
    expect(h.approveReviewItem.mock.calls[0][0].context).toBeUndefined()
  })

  it('passes trimmed context through, but embeds only the question and answer', async () => {
    expect((await patch({ ...approve, context: '  private note  ' })).status).toBe(200)
    expect(h.approveReviewItem.mock.calls[0][0]).toMatchObject({ context: 'private note' })
    expect(h.embedText).toHaveBeenCalledWith(`${approve.question}\n\n${approve.answer}`, 7)
    expect(h.draftAnswerFromContext).not.toHaveBeenCalled()
  })

  it('passes blank context through as an empty string, which clears it', async () => {
    await patch({ ...approve, context: '' })
    expect(h.approveReviewItem.mock.calls[0][0].context).toBe('')
  })
})
