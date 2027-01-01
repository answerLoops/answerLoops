import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { SendResult } from '@/lib/channels/send-result'

// Bug reports and feature requests can get a duplicate notice or a workaround,
// neither of which is ever scored. The team must only hear that one was posted
// once the channel confirms it, and must be asked to check when it doesn't
// (#1037). Only the leaf sender is mocked, so the real lib/channels dispatch
// sits in between. Mocks follow agent-auto-answer-not-posted.test.ts.

const {
  sendToChannel,
  getIntegration,
  reserveAutoDeflect,
  updateTicketAIDraftStatus,
  claimAIDraftTransition,
  restoreAIDraftClaim,
  markSendUnconfirmed,
  generateText,
  assessAnswer,
  canaryHoldActive,
  order,
} = vi.hoisted(() => ({
  sendToChannel: vi.fn(async (_channelId: string, _content: string, _orgId: number): Promise<SendResult> => ({ outcome: 'sent' as const, messageId: 'posted-id' })),
  getIntegration: vi.fn(async () => null as { auto_deflect_enabled: number; confidence_threshold: number | null } | null),
  reserveAutoDeflect: vi.fn(async (_orgId: number, cb: (tx: unknown, allowed: boolean) => Promise<void>) => {
    await cb({}, true)
    return true
  }),
  updateTicketAIDraftStatus: vi.fn(),
  claimAIDraftTransition: vi.fn(async (_id: number, _orgId: number, _from: readonly string[], _to: string): Promise<object | null> => ({ ticket: {}, previous: {}, sendingSince: new Date() })),
  restoreAIDraftClaim: vi.fn(async () => true),
  markSendUnconfirmed: vi.fn(async (_ticketId: number) => {}),
  generateText: vi.fn(async () => ({ text: 'a high-confidence draft answer' })),
  assessAnswer: vi.fn(async () => ({ confidence: 0.95, answered_fully: true, reasoning: 'x' })),
  canaryHoldActive: vi.fn(async () => false),
  order: [] as string[],
}))

vi.mock('@/lib/ai/workaround', () => ({ pickWorkaround: vi.fn(async () => ({ answer: 'turn the setting off and on' })) }))
vi.mock('@/lib/db/queries/kb-canaries', () => ({ canaryHoldActive }))

vi.mock('@/lib/kb/review-capture', () => ({ captureUnansweredQuestion: vi.fn(async () => {}) }))
vi.mock('@/lib/discord/send', () => ({ sendToChannel }))
vi.mock('@/lib/discourse/send', () => ({ postToDiscourseTopic: vi.fn() }))
vi.mock('@/lib/slack/send', () => ({ sendToSlackChannel: vi.fn() }))
vi.mock('@/lib/telegram/send', () => ({ sendToTelegramChat: vi.fn() }))
vi.mock('@/lib/email/reply', () => ({ sendEmailReply: vi.fn() }))
vi.mock('@/lib/google-chat/send', () => ({ sendToGoogleChatSpace: vi.fn() }))
vi.mock('@/lib/db/queries/integrations', () => ({ getIntegration }))
vi.mock('@/lib/db/queries/github', () => ({ getRepoByOwnerAndName: vi.fn(async () => null) }))
vi.mock('@/lib/github/app', () => ({
  getConfiguredRepos: vi.fn(async () => []),
  getInstallationOctokitById: vi.fn(),
}))
vi.mock('@/lib/db/queries/tickets', () => ({
  finishAIDraftSend: vi.fn(async () => true),
  updateTicketAIDraft: vi.fn(),
  updateTicketAIDraftStatus,
  claimAIDraftTransition,
  restoreAIDraftClaim,
  recordAnswerLoopsReply: vi.fn(async () => true),
  getTicketById: vi.fn(async () => ({ id: 1, source_channel_id: 'C123', source_message_id: 'msg-1' })),
}))
vi.mock('@/lib/db/queries/notifications', () => ({ createNotification: vi.fn() }))
vi.mock('@/lib/db/queries/assessments', () => ({
  saveAssessment: vi.fn(async () => {}),
  markSendUnconfirmed,
  getAssessment: vi.fn(async () => ({ confidence: 0.95, held_reason: markSendUnconfirmed.mock.calls.length ? 'send_unconfirmed' : null })),
}))
vi.mock('@/lib/db/queries/feedback', () => ({ mapAnswerMessage: vi.fn(), mapCsatMessage: vi.fn() }))
vi.mock('@/lib/db/queries/csat', () => ({ mapCsatMessage: vi.fn() }))
vi.mock('@/lib/ai/assess', () => ({
  assessAnswer,
  shouldAutoDeflect: (a: { confidence: number; answered_fully: boolean }, threshold = 0.8) => a.confidence >= threshold && a.answered_fully,
  AUTO_DEFLECT_THRESHOLD: 0.8,
  ASSESS_MODEL: 'test-model',
}))
vi.mock('@/lib/billing/usage', () => ({ reserveAutoDeflect }))
vi.mock('@/lib/billing/entitlements-server', () => ({ orgHasFeature: vi.fn(async () => false) }))
vi.mock('@/lib/github/tools', () => ({ searchCode: vi.fn(), readFile: vi.fn(), listFiles: vi.fn() }))
vi.mock('@mastra/core/agent', () => ({
  Agent: class {
    async generate(..._args: unknown[]) {
      return generateText()
    }
  },
}))
vi.mock('@/lib/ai/models', () => ({
  chatModel: vi.fn(async () => 'mock-model'),
  DEFAULT_CHAT_MODEL: 'gpt-4o',
  NoAIProviderConfiguredError: class extends Error {},
}))

const { runAIAgent } = await import('@/lib/ai/agent')
const { createNotification } = await import('@/lib/db/queries/notifications')
const { mapAnswerMessage } = await import('@/lib/db/queries/feedback')
const { updateTicketAIDraft } = await import('@/lib/db/queries/tickets')

const REPLIES = [
  {
    kind: 'duplicate notice',
    duplicates: [{ related_id: 5, similarity: 0.97 }],
    prior: [],
    text: 'already tracking as ticket #5',
    posted: 'Duplicate report linked to ticket #5 — ticket #7',
    waiting: 'Duplicate report linked to ticket #5 — ticket #7',
  },
  {
    kind: 'workaround',
    duplicates: [],
    prior: [{ summary: 'Export does nothing', answer: 'turn the setting off and on' }],
    text: 'turn the setting off and on',
    posted: 'Workaround posted (no fix yet) — ticket #7',
    waiting: 'Workaround found (no fix yet), waiting for review — ticket #7',
  },
]

describe.each(REPLIES)('runAIAgent: a $kind for a bug report', ({ kind, duplicates, prior, text, posted, waiting }) => {
  const unconfirmed = `The ${kind} may not have been posted. Check the conversation, then reply — ticket #7`

  const report = async () => {
    await runAIAgent(1, 'Export does nothing', '42', prior as never, 3, 'discord', 'bug', duplicates as never, 7)
    return vi.mocked(createNotification).mock.calls.map((c) => String(c[1]))
  }

  beforeEach(() => {
    vi.clearAllMocks()
    order.length = 0
    getIntegration.mockResolvedValue({ auto_deflect_enabled: 1, confidence_threshold: null })
    sendToChannel.mockImplementation(async () => { order.push('sent'); return { outcome: 'sent', messageId: 'reply-id' } })
    vi.mocked(createNotification).mockImplementation((async () => { order.push('notified') }) as never)
  })

  it('is announced once the channel has confirmed it', async () => {
    expect(await report()).toEqual([posted])
    expect(order).toEqual(['sent', 'notified'])
    expect(sendToChannel.mock.calls[0][1]).toContain(text)
    expect(mapAnswerMessage).toHaveBeenCalledWith('reply-id', 1)
    expect(claimAIDraftTransition.mock.calls).toEqual([[1, 3, ['posted'], 'sending']])
  })

  it.each([
    ['refuses it', async () => ({ outcome: 'rejected' as const })],
    ['never answers', async () => ({ outcome: 'unknown' as const })],
    ['throws', async () => { throw new Error('timed out') }],
  ])('goes to a person with one notification when the channel %s', async (_name, send) => {
    sendToChannel.mockImplementation(send as never)
    expect(await report()).toEqual([unconfirmed])
    expect(sendToChannel).toHaveBeenCalledTimes(1)
    expect(mapAnswerMessage).not.toHaveBeenCalled()
    expect(claimAIDraftTransition.mock.calls.at(-1)).toEqual([1, 3, ['posted'], 'needs_human'])
    // The draft is open again before it is handed over.
    expect(restoreAIDraftClaim.mock.invocationCallOrder[0]).toBeLessThan(claimAIDraftTransition.mock.invocationCallOrder.at(-1)!)
  })

  it('is announced as waiting when the forum holds it for a moderator', async () => {
    sendToChannel.mockResolvedValue({ outcome: 'queued' } as never)
    expect(await report()).toEqual([`The ${kind} is waiting for a moderator to approve it — ticket #7`])
    expect(mapAnswerMessage).not.toHaveBeenCalled()
  })

  it('says nothing more when a teammate acts on the draft right after an unconfirmed send', async () => {
    sendToChannel.mockResolvedValue({ outcome: 'unknown' })
    claimAIDraftTransition.mockResolvedValueOnce({ ticket: {}, previous: {}, sendingSince: new Date() }).mockResolvedValueOnce(null)
    expect(await report()).toEqual([])
  })

  it('is neither sent nor announced when a teammate handled the draft first', async () => {
    claimAIDraftTransition.mockResolvedValueOnce(null)
    expect(await report()).toEqual([])
    expect(sendToChannel).not.toHaveBeenCalled()

    vi.mocked(updateTicketAIDraft).mockResolvedValueOnce(false as never)
    expect(await report()).toEqual([])
    expect(sendToChannel).not.toHaveBeenCalled()
  })

  it.each([
    ['Automatic replies is off', () => getIntegration.mockResolvedValue({ auto_deflect_enabled: 0, confidence_threshold: null })],
    ['a canary question is failing', () => canaryHoldActive.mockResolvedValueOnce(true)],
  ])('waits for review, and says so, when %s', async (_name, hold) => {
    hold()
    expect(await report()).toEqual([waiting])
    expect(sendToChannel).not.toHaveBeenCalled()
    expect(updateTicketAIDraftStatus).toHaveBeenCalledWith(1, 'needs_human', expect.stringContaining(text))
  })

  it('does not ask for a review of a draft a teammate already handled', async () => {
    getIntegration.mockResolvedValue({ auto_deflect_enabled: 0, confidence_threshold: null })
    updateTicketAIDraftStatus.mockResolvedValueOnce(false)
    expect(await report()).toEqual([])
  })
})
