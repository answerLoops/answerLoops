import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SendResult } from '@/lib/channels/send-result'

// updateAIDraftAction (lib/actions/tickets.ts) must claim the draft before it
// sends anything, so two people acting on the same draft (one on a stale
// screen) cannot both post. The claim itself is atomic SQL, covered in
// ticket-draft-claim.postgres.test.ts; this holds the wiring: what is sent,
// from which row, and what happens when the claim is lost or sending fails.

const m = vi.hoisted(() => ({
  getTicketById: vi.fn(),
  claimAIDraftTransition: vi.fn(),
  restoreAIDraftClaim: vi.fn(async () => true),
  finishAIDraftSend: vi.fn(async () => true),
  recordAnswerLoopsReply: vi.fn(async () => true),
  postReply: vi.fn(async (): Promise<SendResult> => ({ outcome: 'sent' as const, messageId: 'msg-1' })),
  requireOrgAccess: vi.fn(),
}))

vi.mock('@/lib/db/queries/tickets', () => ({
  getTicketById: m.getTicketById,
  addTicketReply: vi.fn(),
  updateTicketStatus: vi.fn(),
  claimAIDraftTransition: m.claimAIDraftTransition,
  restoreAIDraftClaim: m.restoreAIDraftClaim,
  finishAIDraftSend: m.finishAIDraftSend,
  recordAnswerLoopsReply: m.recordAnswerLoopsReply,
}))
vi.mock('@/lib/channels/post-reply', () => ({ postReply: m.postReply, postReplyToGithub: vi.fn() }))
vi.mock('@/lib/self-host-prompts/server', () => ({ firstAnswerPrompt: vi.fn(async () => null) }))
vi.mock('@/lib/auth/org', () => ({ requireOrgAccess: m.requireOrgAccess }))
vi.mock('next/cache', () => ({ refresh: vi.fn() }))

const row = (overrides: Record<string, unknown> = {}) => ({
  id: 1,
  source_platform: 'slack',
  source_channel_id: 'C1',
  source_thread_id: null,
  source_message_id: null,
  ai_draft: 'the answer',
  ...overrides,
})
const since = new Date('2026-12-30T10:00:00.123Z')
const previous = { status: 'posted', draft: 'the answer', skipReason: null }

function form(fields: Record<string, string>): FormData {
  const fd = new FormData()
  for (const [k, v] of Object.entries({ ticketId: '1', ...fields })) fd.set(k, v)
  return fd
}
const act = async (fields: Record<string, string>) =>
  (await import('@/lib/actions/tickets')).updateAIDraftAction(null, form(fields))

const HANDLED = /already handled/

beforeEach(() => {
  vi.clearAllMocks()
  m.getTicketById.mockResolvedValue(row())
  // Only a claim that starts a send has a start time.
  m.claimAIDraftTransition.mockImplementation(async (_id: number, _org: number, _from: readonly string[], to: string) => ({
    ticket: row(), previous, sendingSince: to === 'sending' ? since : null,
  }))
  m.finishAIDraftSend.mockResolvedValue(true)
  m.restoreAIDraftClaim.mockResolvedValue(true)
  m.postReply.mockResolvedValue({ outcome: 'sent' as const, messageId: 'msg-1' })
  m.requireOrgAccess.mockResolvedValue({ ok: true, orgId: 3, userId: 7, role: 'admin', userName: null })
})

describe('updateAIDraftAction: claiming the draft before acting', () => {
  it('claims an approval for this org, from a state a person can still act on, before sending', async () => {
    await act({ action: 'approve' })
    expect(m.claimAIDraftTransition).toHaveBeenCalledWith(1, 3, ['posted', 'needs_human'], 'sending', undefined)
    expect(m.claimAIDraftTransition.mock.invocationCallOrder[0]).toBeLessThan(m.postReply.mock.invocationCallOrder[0])
  })

  it('sends nothing and says so when a teammate already approved', async () => {
    m.claimAIDraftTransition.mockResolvedValue(null)
    const result = await act({ action: 'approve' })
    expect(result?.error).toMatch(HANDLED)
    expect(m.postReply).not.toHaveBeenCalled()
    expect(m.recordAnswerLoopsReply).not.toHaveBeenCalled()
  })

  it('two approvals of the same draft post once', async () => {
    m.claimAIDraftTransition.mockResolvedValueOnce({ ticket: row(), previous, sendingSince: since }).mockResolvedValue(null)
    const [first, second] = await Promise.all([act({ action: 'approve' }), act({ action: 'approve' })])
    expect(m.postReply).toHaveBeenCalledTimes(1)
    expect([first?.error, second?.error].filter(Boolean)).toHaveLength(1)
  })

  it('posts the draft the claim saw, not the earlier read a teammate may have edited since', async () => {
    m.getTicketById.mockResolvedValue(row({ ai_draft: 'stale draft' }))
    m.claimAIDraftTransition.mockResolvedValue({ ticket: row({ ai_draft: 'teammate edit' }), previous, sendingSince: since })
    await act({ action: 'approve' })
    expect(m.postReply).toHaveBeenCalledTimes(1)
    expect((m.postReply.mock.calls[0] as unknown[])[1]).toBe('teammate edit')
  })

  it('an edit is claimed with the new text and sends nothing when the claim is lost', async () => {
    m.claimAIDraftTransition.mockResolvedValue(null)
    const result = await act({ action: 'edit', newDraft: 'better' })
    expect(m.claimAIDraftTransition).toHaveBeenCalledWith(1, 3, ['posted', 'needs_human'], 'sending', 'better')
    expect(result?.error).toMatch(HANDLED)
    expect(m.postReply).not.toHaveBeenCalled()
  })

  it('a dismissal cannot override a draft a teammate already approved', async () => {
    m.claimAIDraftTransition.mockResolvedValue(null)
    const result = await act({ action: 'override' })
    expect(m.claimAIDraftTransition).toHaveBeenCalledWith(1, 3, ['posted', 'needs_human'], 'overridden', undefined)
    expect(result?.error).toMatch(HANDLED)
  })

  it('a won dismissal sends nothing', async () => {
    expect(await act({ action: 'override' })).toBeNull()
    expect(m.postReply).not.toHaveBeenCalled()
  })
})

describe('updateAIDraftAction: undoing a claim whose reply never went out', () => {
  it('puts an approval back when the reply could not be posted, so it can be retried', async () => {
    m.postReply.mockResolvedValue({ outcome: 'rejected' })
    const result = await act({ action: 'approve' })
    expect(result?.error).toMatch(/could not be posted/)
    expect(m.restoreAIDraftClaim).toHaveBeenCalledWith(1, 3, since, previous)
  })

  it('keeps the edited text when the reply could not be posted', async () => {
    m.claimAIDraftTransition.mockResolvedValueOnce({ ticket: row({ ai_draft: 'better' }), previous, sendingSince: since, answerPosted: false })
    m.postReply.mockResolvedValue({ outcome: 'rejected' })
    const result = await act({ action: 'edit', newDraft: 'better' })
    expect(result?.error).toMatch(/^Saved on the ticket/)
    expect(m.restoreAIDraftClaim).toHaveBeenCalledWith(1, 3, since, { ...previous, draft: 'better' })
  })

  it('keeps the edited text for review when an automatic reply already gave the customer the earlier draft', async () => {
    m.claimAIDraftTransition.mockResolvedValueOnce({ ticket: row({ ai_draft: 'better' }), previous, sendingSince: since, answerPosted: true })
    m.postReply.mockResolvedValue({ outcome: 'rejected' })
    await act({ action: 'edit', newDraft: 'better' })
    expect(m.restoreAIDraftClaim).toHaveBeenCalledWith(1, 3, since, { ...previous, draft: 'better', status: 'needs_human' })
  })

  it('approves the draft once the reply is confirmed, then keeps it in the conversation', async () => {
    expect(await act({ action: 'approve' })).toBeNull()
    expect(m.finishAIDraftSend).toHaveBeenCalledWith(1, 3, since, 'approved')
    expect(m.recordAnswerLoopsReply).toHaveBeenCalledWith(1, 'the answer', { messageId: 'msg-1' })
    expect(m.restoreAIDraftClaim).not.toHaveBeenCalled()
  })

  it('keeps the approval for a ticket with nowhere to post (mcp), which is not a failure', async () => {
    m.getTicketById.mockResolvedValue(row({ source_platform: 'mcp' }))
    m.claimAIDraftTransition.mockResolvedValue({ ticket: row({ source_platform: 'mcp' }), previous, sendingSince: since })
    m.postReply.mockResolvedValue({ outcome: 'rejected' })
    expect(await act({ action: 'approve' })).toBeNull()
    expect(m.restoreAIDraftClaim).not.toHaveBeenCalled()
  })
})

describe('updateAIDraftAction: when nobody can tell whether the reply went out', () => {
  it.each([
    ['no usable answer came back', () => m.postReply.mockResolvedValue({ outcome: 'unknown' })],
    ['the sender threw', () => m.postReply.mockRejectedValue(new Error('socket hang up'))],
  ])('marks the draft unconfirmed instead of offering it again: %s', async (_name, fail) => {
    fail()
    const result = await act({ action: 'approve' })
    expect(result?.error).toMatch(/may already be posted/)
    expect(m.finishAIDraftSend).toHaveBeenCalledWith(1, 3, since, 'unconfirmed')
    expect(m.restoreAIDraftClaim).not.toHaveBeenCalled()
    expect(m.recordAnswerLoopsReply).not.toHaveBeenCalled()
  })

  it('an attempt that outlived the cutoff adds nothing next to what a person decided since', async () => {
    m.finishAIDraftSend.mockResolvedValue(false)
    expect(await act({ action: 'approve' })).toBeNull()
    expect(m.recordAnswerLoopsReply).not.toHaveBeenCalled()
  })

  it.each([
    ['posted', { outcome: 'sent' as const, messageId: 'msg-1' }, /was posted.*Don't send it again/],
    ['refused', { outcome: 'rejected' as const }, /was not posted/],
    ['unconfirmed', { outcome: 'unknown' as const }, /couldn't confirm/],
  ])('tells staff what happened when a %s reply cannot be recorded', async (_name, outcome, message) => {
    m.postReply.mockResolvedValue(outcome)
    m.finishAIDraftSend.mockRejectedValue(new Error('database unavailable'))
    m.restoreAIDraftClaim.mockRejectedValue(new Error('database unavailable'))
    expect((await act({ action: 'approve' }))?.error).toMatch(message)
    expect(m.postReply).toHaveBeenCalledTimes(1)
  })
})

describe('updateAIDraftAction: settling an unconfirmed draft', () => {
  it('It was posted approves the draft and keeps it in the conversation without sending', async () => {
    expect(await act({ action: 'confirm_posted' })).toBeNull()
    expect(m.claimAIDraftTransition).toHaveBeenCalledWith(1, 3, ['unconfirmed'], 'approved', undefined)
    expect(m.recordAnswerLoopsReply).toHaveBeenCalledWith(1, 'the answer', { messageId: undefined })
    expect(m.postReply).not.toHaveBeenCalled()
  })

  it('Post it again sends the draft once, and a refusal leaves it unconfirmed', async () => {
    const unconfirmed = { ...previous, status: 'unconfirmed' }
    m.claimAIDraftTransition.mockResolvedValue({ ticket: row(), previous: unconfirmed, sendingSince: since })
    m.postReply.mockResolvedValue({ outcome: 'rejected' })
    const error = (await act({ action: 'post_again' }))?.error
    expect(error).toMatch(/refused the reply this time, but the first one may still be there/)
    expect(error).not.toMatch(/have not seen it/)
    expect(m.claimAIDraftTransition).toHaveBeenCalledWith(1, 3, ['unconfirmed'], 'sending', undefined)
    expect(m.postReply).toHaveBeenCalledTimes(1)
    expect(m.restoreAIDraftClaim).toHaveBeenCalledWith(1, 3, since, unconfirmed)
  })

  it.each(['confirm_posted', 'post_again'])('a second click on %s does nothing', async (action) => {
    m.claimAIDraftTransition.mockResolvedValue(null)
    expect((await act({ action }))?.error).toMatch(HANDLED)
    expect(m.postReply).not.toHaveBeenCalled()
    expect(m.recordAnswerLoopsReply).not.toHaveBeenCalled()
  })
})

describe('updateAIDraftAction: a reply the forum holds for a moderator', () => {
  it('has its own action, so It was posted on an older page cannot settle it', async () => {
    await act({ action: 'confirm_posted' })
    expect(m.claimAIDraftTransition).toHaveBeenLastCalledWith(1, 3, ['unconfirmed'], 'approved', undefined)
    await act({ action: 'confirm_approved' })
    expect(m.claimAIDraftTransition).toHaveBeenLastCalledWith(1, 3, ['queued'], 'approved', undefined)
    expect(m.recordAnswerLoopsReply).toHaveBeenCalledTimes(2)
    expect(m.postReply).not.toHaveBeenCalled()
  })

  it('tells staff to wait for the decision when the ticket cannot be updated', async () => {
    m.postReply.mockResolvedValue({ outcome: 'queued' })
    m.finishAIDraftSend.mockRejectedValueOnce(new Error('database unavailable'))
    expect((await act({ action: 'approve' }))?.error).toBe(
      "The reply is waiting for a moderator, but this ticket couldn't be updated. Don't send it again. Once the moderator has decided, refresh. If they approved it, choose It was posted."
    )
  })
})
