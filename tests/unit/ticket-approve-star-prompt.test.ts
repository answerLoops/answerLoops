import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SendResult } from '@/lib/channels/send-result'

// updateAIDraftAction (lib/actions/tickets.ts) returns `prompt` after an
// approval posts the org's first approved AI answer, so the ticket page can
// show the self-hosted star prompt. The decision itself lives in
// lib/self-host-prompts/server.ts (tested in self-host-prompt-server.test.ts); this
// holds the wiring: when it is asked, with whom, and what reaches the client.

const m = vi.hoisted(() => ({
  getTicketById: vi.fn(),
  claimAIDraftTransition: vi.fn(),
  restoreAIDraftClaim: vi.fn(async () => true),
  finishAIDraftSend: vi.fn(async () => true),
  recordAnswerLoopsReply: vi.fn(async () => true),
  postReply: vi.fn(async (): Promise<SendResult> => ({ outcome: 'sent' as const, messageId: 'msg-1' })),
  postReplyToGithub: vi.fn(async (): Promise<SendResult> => ({ outcome: 'sent' as const, messageId: 'gh-1' })),
  firstAnswerPrompt: vi.fn(async (): Promise<string | null> => 'first_answer'),
  requireOrgAccess: vi.fn(),
}))

vi.mock('@/lib/db/queries/tickets', () => ({
  getTicketById: m.getTicketById,
  addTicketReply: vi.fn(),
  updateTicketStatus: vi.fn(),
  claimAIDraftTransition: m.claimAIDraftTransition,
  restoreAIDraftClaim: m.restoreAIDraftClaim,
  finishAIDraftSend: m.finishAIDraftSend,
  isAnswerPosted: vi.fn(async () => false),
  recordAnswerLoopsReply: m.recordAnswerLoopsReply,
}))
vi.mock('@/lib/channels/post-reply', () => ({ postReply: m.postReply, postReplyToGithub: m.postReplyToGithub }))
vi.mock('@/lib/self-host-prompts/server', () => ({ firstAnswerPrompt: m.firstAnswerPrompt }))
vi.mock('@/lib/auth/org', () => ({ requireOrgAccess: m.requireOrgAccess }))
vi.mock('next/cache', () => ({ refresh: vi.fn() }))

const ticket = (overrides: Record<string, unknown> = {}) => ({
  id: 1,
  source_platform: 'slack',
  source_channel_id: 'C1',
  source_thread_id: null,
  source_message_id: null,
  ai_draft: 'the answer',
  ...overrides,
})

function form(fields: Record<string, string>): FormData {
  const fd = new FormData()
  for (const [k, v] of Object.entries(fields)) fd.set(k, v)
  return fd
}

const act = async (fields: Record<string, string>) =>
  (await import('@/lib/actions/tickets')).updateAIDraftAction(null, form({ ticketId: '1', ...fields }))

beforeEach(() => {
  vi.clearAllMocks()
  m.getTicketById.mockResolvedValue(ticket())
  m.claimAIDraftTransition.mockImplementation(async (_id: number, _org: number, _from: readonly string[], to: string, newDraft?: string) => {
    const current = (await m.getTicketById()) as Record<string, unknown>
    return {
      ticket: newDraft !== undefined ? { ...current, ai_draft: newDraft } : current,
      previous: { status: 'posted', draft: (current.ai_draft as string | null) ?? null, skipReason: null },
      sendingSince: to === 'sending' ? new Date() : null,
    }
  })
  m.postReply.mockResolvedValue({ outcome: 'sent' as const, messageId: 'msg-1' })
  m.firstAnswerPrompt.mockResolvedValue('first_answer')
  m.requireOrgAccess.mockResolvedValue({ ok: true, orgId: 3, userId: 7, role: 'admin', userName: null })
})

describe('updateAIDraftAction: the first-answer star prompt', () => {
  it('returns the prompt after an approved answer is posted, asking about the signed-in person', async () => {
    expect(await act({ action: 'approve' })).toEqual({ prompt: 'first_answer' })
    expect(m.firstAnswerPrompt).toHaveBeenCalledWith({ userId: 7, orgId: 3, role: 'admin' })
  })

  it('returns nothing extra when the server says no prompt', async () => {
    m.firstAnswerPrompt.mockResolvedValue(null)
    expect(await act({ action: 'approve' })).toBeNull()
  })

  it('never asks when the answer could not be posted, and reports the failure instead', async () => {
    m.postReply.mockResolvedValue({ outcome: 'rejected' })
    const result = await act({ action: 'approve' })
    expect(result?.error).toMatch(/could not be posted/)
    expect(result).not.toHaveProperty('prompt')
    expect(m.firstAnswerPrompt).not.toHaveBeenCalled()
  })

  it('never asks for an MCP ticket, which has nowhere to post', async () => {
    m.getTicketById.mockResolvedValue(ticket({ source_platform: 'mcp' }))
    expect(await act({ action: 'approve' })).toBeNull()
    expect(m.firstAnswerPrompt).not.toHaveBeenCalled()
  })

  it('never asks for an override or an edit', async () => {
    await act({ action: 'override' })
    await act({ action: 'edit', newDraft: 'changed' })
    expect(m.firstAnswerPrompt).not.toHaveBeenCalled()
  })
})
