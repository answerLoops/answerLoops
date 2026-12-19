import { beforeEach, describe, expect, it, vi } from 'vitest'

// updateAIDraftAction (lib/actions/tickets.ts) must claim the draft before it
// sends anything, so two people acting on the same draft (one on a stale
// screen) cannot both post. The claim itself is atomic SQL, covered in
// ticket-draft-claim.postgres.test.ts; this holds the wiring: what is sent,
// from which row, and what happens when the claim is lost or sending fails.

const m = vi.hoisted(() => ({
  getTicketById: vi.fn(),
  claimAIDraftTransition: vi.fn(),
  restoreAIDraftClaim: vi.fn(async () => true),
  recordAnswerLoopsReply: vi.fn(async () => true),
  postReply: vi.fn(async (): Promise<string | null> => 'msg-1'),
  requireOrgAccess: vi.fn(),
}))

vi.mock('@/lib/db/queries/tickets', () => ({
  getTicketById: m.getTicketById,
  addTicketReply: vi.fn(),
  updateTicketStatus: vi.fn(),
  claimAIDraftTransition: m.claimAIDraftTransition,
  restoreAIDraftClaim: m.restoreAIDraftClaim,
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
  m.claimAIDraftTransition.mockResolvedValue({ ticket: row(), previous })
  m.postReply.mockResolvedValue('msg-1')
  m.requireOrgAccess.mockResolvedValue({ ok: true, orgId: 3, userId: 7, role: 'admin', userName: null })
})

describe('updateAIDraftAction: claiming the draft before acting', () => {
  it('claims an approval for this org, from a state a person can still act on, before sending', async () => {
    await act({ action: 'approve' })
    expect(m.claimAIDraftTransition).toHaveBeenCalledWith(1, 3, ['posted', 'needs_human'], 'approved', undefined)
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
    m.claimAIDraftTransition.mockResolvedValueOnce({ ticket: row(), previous }).mockResolvedValue(null)
    const [first, second] = await Promise.all([act({ action: 'approve' }), act({ action: 'approve' })])
    expect(m.postReply).toHaveBeenCalledTimes(1)
    expect([first?.error, second?.error].filter(Boolean)).toHaveLength(1)
  })

  it('posts the draft the claim saw, not the earlier read a teammate may have edited since', async () => {
    m.getTicketById.mockResolvedValue(row({ ai_draft: 'stale draft' }))
    m.claimAIDraftTransition.mockResolvedValue({ ticket: row({ ai_draft: 'teammate edit' }), previous })
    await act({ action: 'approve' })
    expect(m.postReply).toHaveBeenCalledTimes(1)
    expect((m.postReply.mock.calls[0] as unknown[])[1]).toBe('teammate edit')
  })

  it('an edit is claimed with the new text and sends nothing when the claim is lost', async () => {
    m.claimAIDraftTransition.mockResolvedValue(null)
    const result = await act({ action: 'edit', newDraft: 'better' })
    expect(m.claimAIDraftTransition).toHaveBeenCalledWith(1, 3, ['posted', 'needs_human'], 'approved', 'better')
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
    m.postReply.mockResolvedValue(null)
    const result = await act({ action: 'approve' })
    expect(result?.error).toMatch(/could not be posted/)
    expect(m.restoreAIDraftClaim).toHaveBeenCalledWith(1, 3, 'approved', previous)
  })

  it('puts an edit back when the reply could not be posted', async () => {
    m.postReply.mockResolvedValue(null)
    await act({ action: 'edit', newDraft: 'better' })
    expect(m.restoreAIDraftClaim).toHaveBeenCalledWith(1, 3, 'approved', previous)
  })

  it('keeps the approval when the reply went out', async () => {
    await act({ action: 'approve' })
    expect(m.restoreAIDraftClaim).not.toHaveBeenCalled()
  })

  it('keeps the approval for a ticket with nowhere to post (mcp), which is not a failure', async () => {
    m.getTicketById.mockResolvedValue(row({ source_platform: 'mcp' }))
    m.claimAIDraftTransition.mockResolvedValue({ ticket: row({ source_platform: 'mcp' }), previous })
    m.postReply.mockResolvedValue(null)
    expect(await act({ action: 'approve' })).toBeNull()
    expect(m.restoreAIDraftClaim).not.toHaveBeenCalled()
  })
})
