import { describe, it, expect, vi, beforeEach } from 'vitest'

// A reply that used code from the configured repositories always waits for a
// person to approve it, even when the channel sends automatic replies and the
// answer clears the confidence bar. Only the generic acknowledgment goes out,
// the quota is untouched, the reason is recorded, and staff are told why.
// Mocks follow agent-canary-hold.test.ts.

const repos = vi.hoisted(() => ({
  list: [] as string[],
  toolToCall: null as null | 'searchCode' | 'readFile' | 'listFiles',
}))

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
  sendToSlackChannel: vi.fn(async (_channel: string, _content: string, _orgId: number, _threadTs?: string) => 'posted-ts'),
  sendToChannel: vi.fn(async (_channelId: string, _content: string, _orgId: number) => 'posted-id'),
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
  postToCirclePost: vi.fn(async (_postId: string, _content: string, _orgId: number): Promise<string | null> => '777'),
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
  getConfiguredRepos: vi.fn(async () => repos.list),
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
vi.mock('@mastra/core/tools', () => ({ createTool: (t: unknown) => t }))
vi.mock('@/lib/github/tools', () => ({
  searchCode: vi.fn(async () => [{ path: 'src/a.ts', fragment: 'x' }]),
  readFile: vi.fn(async () => 'file text'),
  listFiles: vi.fn(async () => ['src']),
}))
vi.mock('@mastra/core/agent', () => ({
  Agent: class {
    tools: Record<string, { execute: (input: Record<string, string>) => Promise<unknown> }> | undefined
    constructor(config: { tools?: Record<string, { execute: (input: Record<string, string>) => Promise<unknown> }> }) {
      this.tools = config.tools
    }
    async generate(..._args: unknown[]) {
      // The model calls whichever repository tool the test asks for.
      if (repos.toolToCall && this.tools) {
        await this.tools[repos.toolToCall].execute({ query: 'q', path: 'src/a.ts', repo: 'owner/repo' })
      }
      return generateText()
    }
  },
}))
vi.mock('@/lib/ai/models', () => ({
  chatModel: vi.fn(async () => 'mock-model'),
  DEFAULT_CHAT_MODEL: 'gpt-4o',
  NoAIProviderConfiguredError: class extends Error {},
}))

describe('runAIAgent: replies that used repository code wait for review', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    repos.list = ['owner/repo']
    repos.toolToCall = null
    generateText.mockResolvedValue({ text: 'a high-confidence draft answer' })
    assessAnswer.mockResolvedValue({ confidence: 0.95, answered_fully: true, reasoning: 'x' })
    getIntegration.mockResolvedValue({ auto_deflect_enabled: 1, confidence_threshold: null })
    getRepoByOwnerAndName.mockResolvedValue({ id: 1, org_id: 3, installation_id: 42, auto_deflect_enabled: 1 })
    canaryHoldActive.mockResolvedValue(false)
  })

  const run = async (platform: 'slack' | 'github' = 'slack', channel = 'C123') => {
    const { runAIAgent } = await import('@/lib/ai/agent')
    await runAIAgent(1, 'a question', channel, [], 3, platform, 'general_question', [], 4)
  }

  it('still sends automatically when repositories are configured but the draft did not use them', async () => {
    await run()
    expect(sendToSlackChannel.mock.calls[0][1]).toContain('a high-confidence draft answer')
    expect(reserveAutoDeflect).toHaveBeenCalled()
    expect(saveAssessment).toHaveBeenCalledWith(expect.objectContaining({ heldReason: null, autoDeflected: true }), expect.anything())
  })

  for (const tool of ['searchCode', 'readFile', 'listFiles'] as const) {
    it(`holds a confident answer after ${tool}: only the generic ack goes out, quota untouched, reason recorded`, async () => {
      repos.toolToCall = tool
      await run()
      expect(sendToSlackChannel).toHaveBeenCalledOnce()
      const [, sent] = sendToSlackChannel.mock.calls[0]
      expect(sent).toContain('a team member will follow up shortly')
      expect(sent).not.toContain('a high-confidence draft answer')
      expect(reserveAutoDeflect).not.toHaveBeenCalled()
      expect(saveAssessment).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ ticketId: 1, autoDeflected: false, heldReason: 'repo_grounded' })
      )
      expect(updateTicketAIDraftStatus).toHaveBeenCalledWith(1, 'needs_human', undefined, undefined)
      expect(createNotification).toHaveBeenCalledWith(
        'ai_draft_ready',
        'Ready to send (95%) — used repository code, so it waits for review — ticket #4',
        1,
        3
      )
    })
  }

  it('holds a confident GitHub answer too: the comment is the generic ack, never the draft', async () => {
    repos.toolToCall = 'readFile'
    await run('github', 'owner/repo')
    expect(createComment).toHaveBeenCalledOnce()
    expect(createComment.mock.calls[0][0].body).toContain('a team member will follow up shortly')
    expect(createComment.mock.calls[0][0].body).not.toContain('a high-confidence draft answer')
    expect(saveAssessment).toHaveBeenCalledWith(expect.objectContaining({ heldReason: 'repo_grounded' }))
  })

  it('records no held reason for a low-confidence answer, which would not have been sent anyway', async () => {
    repos.toolToCall = 'readFile'
    assessAnswer.mockResolvedValue({ confidence: 0.3, answered_fully: false, reasoning: 'x' })
    await run()
    expect(saveAssessment).toHaveBeenCalledWith(expect.objectContaining({ heldReason: null, autoDeflected: false }))
    expect(createNotification).toHaveBeenCalledWith('ai_draft_ready', 'Needs human review (30%) — ticket #4', 1, 3)
  })

  it('records no repository hold when the channel would not send anyway', async () => {
    repos.toolToCall = 'readFile'
    getIntegration.mockResolvedValue({ auto_deflect_enabled: 0, confidence_threshold: null })
    await run()
    expect(saveAssessment).toHaveBeenCalledWith(expect.objectContaining({ heldReason: null, autoDeflected: false }))
    expect(createNotification).toHaveBeenCalledWith('ai_draft_ready', 'Ready to send (95%) — Automatic replies is off — ticket #4', 1, 3)
  })

  it('a failing canary still takes precedence as the recorded reason', async () => {
    repos.toolToCall = 'readFile'
    canaryHoldActive.mockResolvedValue(true)
    await run()
    expect(saveAssessment).toHaveBeenCalledWith(expect.objectContaining({ heldReason: 'canary_failing' }))
  })
})
