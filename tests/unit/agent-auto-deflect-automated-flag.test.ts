import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { SendResult } from '@/lib/channels/send-result'

// The email automated reply limit counts only outbound rows recorded as
// automated. runAIAgent's auto-deflect path is the one sender that answers by
// itself, so it must hand automated = true all the way down to
// sendEmailReply. This reuses the deterministic AI-mock harness from
// auto-deflect-toggle-remaining-platforms.test.ts (a fake Agent.generate, so
// no network or tokens) and mocks only the leaf senders, so the real
// lib/channels/post-reply.ts dispatch sits in between.

const {
  sendToChannel,
  sendToTelegramChat,
  sendEmailReply,
  sendToGoogleChatSpace,
  getIntegration,
  reserveAutoDeflect,
  updateTicketAIDraftStatus,
  generateText,
  assessAnswer,
} = vi.hoisted(() => ({
  sendToChannel: vi.fn(async (_channelId: string, _content: string, _orgId: number): Promise<SendResult> => ({ outcome: 'sent' as const, messageId: 'posted-id' })),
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
  generateText: vi.fn(async () => ({ text: 'a high-confidence draft answer' })),
  assessAnswer: vi.fn(async () => ({ confidence: 0.95, answered_fully: true, reasoning: 'x' })),
}))

vi.mock('@/lib/kb/review-capture', () => ({ captureUnansweredQuestion: vi.fn(async () => {}) }))
vi.mock('@/lib/discord/send', () => ({ sendToChannel }))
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
  claimAIDraftTransition: vi.fn(async () => ({ ticket: {}, previous: {}, sendingSince: new Date() })),
  restoreAIDraftClaim: vi.fn(async () => true),
  updateTicketAIDraft: vi.fn(),
  updateTicketAIDraftStatus,
  getTicketById: vi.fn(async () => ({ id: 1, source_channel_id: 'C123', source_message_id: 'msg-1' })),
}))
vi.mock('@/lib/db/queries/notifications', () => ({ createNotification: vi.fn() }))
vi.mock('@/lib/db/queries/assessments', () => ({ saveAssessment: vi.fn(async () => {}) }))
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
    constructor(_config: unknown) {}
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

describe('runAIAgent: an automatic email answer is recorded as automated', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    generateText.mockResolvedValue({ text: 'a high-confidence draft answer' })
    assessAnswer.mockResolvedValue({ confidence: 0.95, answered_fully: true, reasoning: 'x' })
    getIntegration.mockResolvedValue({ auto_deflect_enabled: 1, confidence_threshold: null })
  })

  it('sends the auto-deflected answer and its rating prompt with automated = true', async () => {
    const { runAIAgent } = await import('@/lib/ai/agent')

    await runAIAgent(1, 'a question', 'customer@example.com', [], 3, 'email', 'general_question', [], 1)

    // The answer, then the CSAT rating prompt as a follow-up. Both are sent
    // by answerLoops itself, so both are recorded as automated.
    expect(sendEmailReply).toHaveBeenCalledTimes(2)
    expect(sendEmailReply.mock.calls[0]).toEqual([
      'customer@example.com',
      expect.stringContaining('a high-confidence draft answer'),
      3,
      1,
      true,
    ])
    expect(sendEmailReply.mock.calls[1]).toEqual([
      'customer@example.com',
      expect.stringContaining('How would you rate this answer?'),
      3,
      1,
      true,
    ])
  })

  it('sends nothing, automated or not, when Automatic Deflections is off', async () => {
    getIntegration.mockResolvedValue({ auto_deflect_enabled: 0, confidence_threshold: null })
    const { runAIAgent } = await import('@/lib/ai/agent')

    await runAIAgent(1, 'a question', 'customer@example.com', [], 3, 'email', 'general_question', [], 1)

    expect(sendEmailReply).not.toHaveBeenCalled()
  })
})
