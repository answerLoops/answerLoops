import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { SendResult } from '@/lib/channels/send-result'

// An automatic answer counts as given only once the channel confirms it. Until
// then the customer may have seen nothing, so no rating prompt may follow and
// staff must not be told it was answered. This reuses the AI-mock harness from
// agent-auto-deflect-automated-flag.test.ts and mocks only the leaf senders, so
// the real lib/channels/post-reply.ts dispatch sits in between.

const {
  sendToChannel,
  postToDiscourseTopic,
  sendToTelegramChat,
  sendEmailReply,
  sendToGoogleChatSpace,
  getIntegration,
  reserveAutoDeflect,
  updateTicketAIDraftStatus,
  claimAIDraftTransition,
  restoreAIDraftClaim,
  finishAIDraftSend,
  markSendUnconfirmed,
  generateText,
  assessAnswer,
} = vi.hoisted(() => ({
  sendToChannel: vi.fn(async (_channelId: string, _content: string, _orgId: number): Promise<SendResult> => ({ outcome: 'sent' as const, messageId: 'posted-id' })),
  postToDiscourseTopic: vi.fn(async (_topicId: string, _content: string, _orgId: number): Promise<SendResult> => ({ outcome: 'sent' as const, messageId: 'posted-id' })),
  sendToTelegramChat: vi.fn(async (_chatId: string, _content: string, _orgId: number): Promise<SendResult> => ({ outcome: 'sent' as const, messageId: 'posted-id' })),
  sendEmailReply: vi.fn(
    async (_to: string, _content: string, _orgId: number, _ticketId?: number, _automated?: boolean): Promise<SendResult> => ({ outcome: 'sent' as const, messageId: 'posted-id' })),
  sendToGoogleChatSpace: vi.fn(async (_spaceId: string, _content: string, _orgId: number): Promise<SendResult> => ({ outcome: 'sent' as const, messageId: 'posted-id' })),
  getIntegration: vi.fn(async () => null as { auto_deflect_enabled: number; confidence_threshold: number | null } | null),
  reserveAutoDeflect: vi.fn(async (_orgId: number, cb: (tx: unknown, allowed: boolean) => Promise<void>) => {
    await cb({}, true)
    return true
  }),
  updateTicketAIDraftStatus: vi.fn(),
  claimAIDraftTransition: vi.fn(async (_id: number, _orgId: number, _from: readonly string[], _to: string): Promise<object | null> => ({ ticket: {}, previous: {}, sendingSince: new Date() })),
  restoreAIDraftClaim: vi.fn(async () => true),
  finishAIDraftSend: vi.fn(async (_id: number, _orgId: number, _since: Date, _status: string) => true),
  markSendUnconfirmed: vi.fn(async (_ticketId: number) => {}),
  generateText: vi.fn(async () => ({ text: 'a high-confidence draft answer' })),
  assessAnswer: vi.fn(async () => ({ confidence: 0.95, answered_fully: true, reasoning: 'x' })),
}))

vi.mock('@/lib/kb/review-capture', () => ({ captureUnansweredQuestion: vi.fn(async () => {}) }))
vi.mock('@/lib/discord/send', () => ({ sendToChannel }))
vi.mock('@/lib/discourse/send', () => ({ postToDiscourseTopic }))
vi.mock('@/lib/slack/send', () => ({ sendToSlackChannel: vi.fn() }))
vi.mock('@/lib/telegram/send', () => ({ sendToTelegramChat }))
vi.mock('@/lib/email/reply', () => ({ sendEmailReply }))
vi.mock('@/lib/google-chat/send', () => ({ sendToGoogleChatSpace }))
vi.mock('@/lib/db/queries/integrations', () => ({ getIntegration }))
vi.mock('@/lib/db/queries/github', () => ({ getRepoByOwnerAndName: vi.fn(async () => null) }))
vi.mock('@/lib/github/app', () => ({
  getConfiguredRepos: vi.fn(async () => []),
  getInstallationOctokitById: vi.fn(),
}))
vi.mock('@/lib/db/queries/tickets', () => ({
  updateTicketAIDraft: vi.fn(),
  updateTicketAIDraftStatus,
  claimAIDraftTransition,
  restoreAIDraftClaim,
  finishAIDraftSend,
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

// Load these once while the file is collected. Cold-loading them can take
// several seconds on a busy machine, and inside the first test that load
// counts against the test's 5s timeout. Later imports in this file reuse the
// packages loaded here.
await import('@/lib/ai/agent')

const CHANNELS = [
  { platform: 'discord' as const, send: sendToChannel },
  { platform: 'discourse' as const, send: postToDiscourseTopic },
]

async function answer(platform: 'discord' | 'discourse') {
  const { runAIAgent } = await import('@/lib/ai/agent')
  await runAIAgent(1, 'a question', '42', [], 3, platform, 'general_question', [], 7)
  const { createNotification } = await import('@/lib/db/queries/notifications')
  return vi.mocked(createNotification).mock.calls.map((c) => String(c[1]))
}

describe.each(CHANNELS)('runAIAgent: an automatic answer on $platform', ({ platform, send }) => {
  beforeEach(() => {
    vi.clearAllMocks()
    getIntegration.mockResolvedValue({ auto_deflect_enabled: 1, confidence_threshold: null })
  })

  it('is recorded, rated and announced once when the channel confirms it', async () => {
    send.mockResolvedValueOnce({ outcome: 'sent' as const, messageId: 'answer-id' }).mockResolvedValueOnce({ outcome: 'sent' as const, messageId: 'csat-id' })
    const { mapAnswerMessage } = await import('@/lib/db/queries/feedback')
    const { mapCsatMessage } = await import('@/lib/db/queries/csat')

    expect(await answer(platform)).toEqual(['Auto-answered (95%) — ticket #7'])

    expect(send).toHaveBeenCalledTimes(2)
    expect(send.mock.calls[1][1]).toContain('How would you rate this answer?')
    expect(mapAnswerMessage).toHaveBeenCalledWith('answer-id', 1)
    expect(mapCsatMessage).toHaveBeenCalledWith('csat-id', 1)
    expect(updateTicketAIDraftStatus).not.toHaveBeenCalled()
    expect(claimAIDraftTransition.mock.calls).toEqual([[1, 3, ['posted'], 'sending']])
    expect(restoreAIDraftClaim).toHaveBeenCalledTimes(1)
    expect(markSendUnconfirmed).not.toHaveBeenCalled()
  })

  it('is recorded even when the staff notification cannot be written', async () => {
    send.mockResolvedValueOnce({ outcome: 'sent' as const, messageId: 'answer-id' })
    const { createNotification } = await import('@/lib/db/queries/notifications')
    vi.mocked(createNotification).mockRejectedValueOnce(new Error('database unavailable'))
    const { mapAnswerMessage } = await import('@/lib/db/queries/feedback')

    await answer(platform)

    expect(mapAnswerMessage).toHaveBeenCalledWith('answer-id', 1)
  })

  it.each([
    ['returns no message id', () => send.mockResolvedValueOnce({ outcome: 'rejected' })],
    ['throws', () => send.mockRejectedValueOnce(new Error('timed out'))],
  ])('goes to a person, with no rating prompt, when the sender %s', async (_name, fail) => {
    fail()
    const { mapAnswerMessage } = await import('@/lib/db/queries/feedback')
    const { mapCsatMessage } = await import('@/lib/db/queries/csat')

    expect(await answer(platform)).toEqual([
      'Automatic answer (95%) may not have been posted. Check the conversation, then reply — ticket #7',
    ])

    // One attempt: no rating prompt, and no second try at the answer.
    expect(send).toHaveBeenCalledTimes(1)
    expect(mapAnswerMessage).not.toHaveBeenCalled()
    expect(mapCsatMessage).not.toHaveBeenCalled()
    // 'needs_human' keeps the draft open for approval, and off "Posted to …".
    // Only a draft still marked as posted moves.
    expect(claimAIDraftTransition).toHaveBeenCalledWith(1, 3, ['posted'], 'needs_human')
    // Saved before the draft moves: a teammate's own failed send looks for it.
    expect(markSendUnconfirmed).toHaveBeenCalledWith(1)
    expect(markSendUnconfirmed.mock.invocationCallOrder[0]).toBeLessThan(claimAIDraftTransition.mock.invocationCallOrder.at(-1)!)
    expect(updateTicketAIDraftStatus).not.toHaveBeenCalled()
  })

  it('is not sent when a teammate handled the draft while it was scored', async () => {
    claimAIDraftTransition.mockResolvedValueOnce(null)

    expect(await answer(platform)).toEqual([])

    expect(send).not.toHaveBeenCalled()
    expect(markSendUnconfirmed).not.toHaveBeenCalled()
    expect(updateTicketAIDraftStatus).not.toHaveBeenCalled()
  })
})

describe('runAIAgent: an automatic answer the forum holds for a moderator', () => {
  it('is announced as waiting, not as answered, with no rating prompt and no published message', async () => {
    vi.clearAllMocks()
    getIntegration.mockResolvedValue({ auto_deflect_enabled: 1, confidence_threshold: null })
    postToDiscourseTopic.mockResolvedValueOnce({ outcome: 'queued' })
    const { mapAnswerMessage } = await import('@/lib/db/queries/feedback')

    expect(await answer('discourse')).toEqual(['Automatic answer (95%) is waiting for a moderator to approve it — ticket #7'])

    expect(postToDiscourseTopic).toHaveBeenCalledTimes(1)
    expect(mapAnswerMessage).not.toHaveBeenCalled()
    expect(markSendUnconfirmed).toHaveBeenCalledWith(1, 'send_queued')
    // It goes from being sent straight to waiting, so nobody can approve it
    // in between and queue a second copy.
    expect(finishAIDraftSend).toHaveBeenCalledWith(1, 3, expect.any(Date), 'queued')
    expect(restoreAIDraftClaim).not.toHaveBeenCalled()
  })
})
