import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { SendResult } from '@/lib/channels/send-result'

// The canary review hold (#712): a workspace can hold every automatic reply
// for review while one of its canary questions is failing. runAIAgent asks
// canaryHoldActive only when the channel would otherwise send; a held,
// confident answer is saved with heldReason 'canary_failing', is not sent,
// and the staff notification says why. If the check itself fails, the
// channel's own Automatic Deflections switch decides, as before the setting.
// Mocks follow auto-deflect-toggle.test.ts.

const {
  sendToSlackChannel,
  sendToChannel,
  createComment,
  getRepoByOwnerAndName,
  updateTicketAIDraftStatus,
  reserveAutoDeflect,
  getIntegration,
  generateText,
  assessAnswer,
  captureUnansweredQuestion,
  createNotification,
  postToCirclePost,
  saveAssessment,
  canaryHoldActive,
  logger,
} = vi.hoisted(() => ({
  sendToSlackChannel: vi.fn(async (_channel: string, _content: string, _orgId: number, _threadTs?: string): Promise<SendResult> => ({ outcome: 'sent' as const, messageId: 'posted-ts' })),
  sendToChannel: vi.fn(async (_channelId: string, _content: string, _orgId: number): Promise<SendResult> => ({ outcome: 'sent' as const, messageId: 'posted-id' })),
  createComment: vi.fn(async (_params: { owner: string; repo: string; issue_number: number; body: string }) => ({ data: { id: 999 } })),
  getRepoByOwnerAndName: vi.fn(async () => ({ id: 1, org_id: 3, installation_id: 42, auto_deflect_enabled: 0 })),
  updateTicketAIDraftStatus: vi.fn(),
  reserveAutoDeflect: vi.fn(async (_orgId: number, cb: (tx: unknown, allowed: boolean) => Promise<void>) => {
    await cb({}, true)
    return true
  }),
  getIntegration: vi.fn(async () => null as { auto_deflect_enabled: number; confidence_threshold: number | null } | null),
  generateText: vi.fn(async () => ({ text: 'a high-confidence draft answer' })),
  assessAnswer: vi.fn(async () => ({ confidence: 0.95, answered_fully: true, reasoning: 'x' })),
  captureUnansweredQuestion: vi.fn(async () => {}),
  createNotification: vi.fn(),
  postToCirclePost: vi.fn(async (_postId: string, _content: string, _orgId: number): Promise<SendResult> => ({ outcome: 'sent' as const, messageId: '777' })),
  saveAssessment: vi.fn(async (_input: Record<string, unknown>, _tx?: unknown) => {}),
  canaryHoldActive: vi.fn(async (_orgId: number) => false),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

vi.mock('@/lib/kb/review-capture', () => ({ captureUnansweredQuestion }))
vi.mock('@/lib/slack/send', () => ({ sendToSlackChannel }))
vi.mock('@/lib/discord/send', () => ({ sendToChannel }))
vi.mock('@/lib/telegram/send', () => ({ sendToTelegramChat: vi.fn() }))
vi.mock('@/lib/email/reply', () => ({ sendEmailReply: vi.fn() }))
vi.mock('@/lib/google-chat/send', () => ({ sendToGoogleChatSpace: vi.fn() }))
vi.mock('@/lib/circle/send', () => ({ postToCirclePost }))
vi.mock('@/lib/db/queries/integrations', () => ({ getIntegration }))
vi.mock('@/lib/db/queries/github', () => ({ getRepoByOwnerAndName }))
vi.mock('@/lib/github/app', () => ({
  getConfiguredRepos: vi.fn(async () => []),
  getInstallationOctokitById: vi.fn(async () => ({ auth: vi.fn(), rest: { issues: { createComment } } })),
}))
vi.mock('@/lib/db/queries/tickets', () => ({
  claimAIDraftTransition: vi.fn(async () => ({ ticket: {}, previous: {}, sendingSince: new Date() })),
  restoreAIDraftClaim: vi.fn(async () => true),
  updateTicketAIDraft: vi.fn(),
  updateTicketAIDraftStatus,
  getTicketById: vi.fn(async () => ({ id: 1, source_channel_id: 'owner/repo', source_message_id: 'github-issue-owner-repo-42' })),
}))
vi.mock('@/lib/db/queries/notifications', () => ({ createNotification }))
vi.mock('@/lib/db/queries/assessments', () => ({ saveAssessment }))
vi.mock('@/lib/db/queries/kb-canaries', () => ({ canaryHoldActive }))
vi.mock('@/lib/logger', () => ({ logger }))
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

describe('runAIAgent: canary review hold', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    generateText.mockResolvedValue({ text: 'a high-confidence draft answer' })
    assessAnswer.mockResolvedValue({ confidence: 0.95, answered_fully: true, reasoning: 'x' })
    getIntegration.mockResolvedValue({ auto_deflect_enabled: 1, confidence_threshold: null })
    getRepoByOwnerAndName.mockResolvedValue({ id: 1, org_id: 3, installation_id: 42, auto_deflect_enabled: 1 })
    canaryHoldActive.mockResolvedValue(false)
  })

  const run = async (platform: 'slack' | 'github' | 'circle' = 'slack', channel = 'C123') => {
    const { runAIAgent } = await import('@/lib/ai/agent')
    await runAIAgent(1, 'a question', channel, [], 3, platform, 'general_question', [], 4)
  }

  it('sends as usual when no canary is failing, and records no held reason', async () => {
    await run()
    expect(canaryHoldActive).toHaveBeenCalledExactlyOnceWith(3)
    expect(sendToSlackChannel).toHaveBeenCalled()
    expect(reserveAutoDeflect).toHaveBeenCalled()
    expect(saveAssessment).toHaveBeenCalledWith(expect.objectContaining({ heldReason: null, autoDeflected: true }), expect.anything())
  })

  it('holds a confident answer while a canary fails: only the generic ack goes out, quota untouched, reason recorded', async () => {
    canaryHoldActive.mockResolvedValue(true)
    await run()
    expect(sendToSlackChannel).toHaveBeenCalledOnce()
    const [, sent] = sendToSlackChannel.mock.calls[0]
    expect(sent).toContain('a team member will follow up shortly')
    expect(sent).not.toContain('a high-confidence draft answer')
    expect(reserveAutoDeflect).not.toHaveBeenCalled()
    expect(saveAssessment).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ ticketId: 1, confidence: 0.95, autoDeflected: false, heldReason: 'canary_failing' })
    )
    expect(updateTicketAIDraftStatus).toHaveBeenCalledWith(1, 'needs_human', undefined, undefined)
    expect(createNotification).toHaveBeenCalledWith(
      'ai_draft_ready',
      'Ready to send (95%) — held while a canary question is failing — ticket #4',
      1,
      3
    )
  })

  it('holds a confident GitHub answer too: the comment is the generic ack, never the draft', async () => {
    canaryHoldActive.mockResolvedValue(true)
    await run('github', 'owner/repo')
    expect(createComment).toHaveBeenCalledOnce()
    expect(createComment.mock.calls[0][0].body).toContain('a team member will follow up shortly')
    expect(createComment.mock.calls[0][0].body).not.toContain('a high-confidence draft answer')
    expect(sendToChannel).not.toHaveBeenCalled()
    expect(saveAssessment).toHaveBeenCalledWith(expect.objectContaining({ heldReason: 'canary_failing' }))
  })

  it('records no held reason for a low-confidence answer, which would not have been sent anyway', async () => {
    canaryHoldActive.mockResolvedValue(true)
    assessAnswer.mockResolvedValue({ confidence: 0.3, answered_fully: false, reasoning: 'x' })
    await run()
    expect(saveAssessment).toHaveBeenCalledWith(expect.objectContaining({ heldReason: null, autoDeflected: false }))
    expect(createNotification).toHaveBeenCalledWith('ai_draft_ready', 'Needs human review (30%) — ticket #4', 1, 3)
    // The hold is for knowledge-base answers; the fixed acknowledgement still goes out.
    expect(sendToSlackChannel).toHaveBeenCalledOnce()
    expect(sendToSlackChannel.mock.calls[0][1]).toContain('a team member will follow up shortly')
  })

  it('never asks about canaries when the channel would not send anyway', async () => {
    getIntegration.mockResolvedValue({ auto_deflect_enabled: 0, confidence_threshold: null })
    await run()
    expect(canaryHoldActive).not.toHaveBeenCalled()
    expect(saveAssessment).toHaveBeenCalledWith(expect.objectContaining({ heldReason: null }))
    expect(createNotification).toHaveBeenCalledWith(
      'ai_draft_ready',
      'Ready to send (95%) — Automatic replies is off — ticket #4',
      1,
      3
    )
  })

  it('never asks about canaries for a GitHub repo with Automatic Deflections off', async () => {
    getRepoByOwnerAndName.mockResolvedValue({ id: 1, org_id: 3, installation_id: 42, auto_deflect_enabled: 0 })
    await run('github', 'owner/repo')
    expect(canaryHoldActive).not.toHaveBeenCalled()
  })

  it('falls back to the channel setting and sends when the hold check fails, logging the error', async () => {
    canaryHoldActive.mockRejectedValue(new Error('relation kb_canary_results does not exist'))
    await run()
    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining('canary hold check failed'),
      expect.objectContaining({ orgId: 3, ticketId: 1 })
    )
    expect(sendToSlackChannel).toHaveBeenCalled()
    expect(reserveAutoDeflect).toHaveBeenCalled()
    expect(saveAssessment).toHaveBeenCalledWith(expect.objectContaining({ heldReason: null }), expect.anything())
    expect(createNotification).toHaveBeenCalledWith('ai_draft_ready', 'Auto-answered (95%) — ticket #4', 1, 3)
  })
})
