import { describe, it, expect, vi, beforeEach } from 'vitest'

// A confident answer in the wrong language is never posted: only the generic
// acknowledgment goes out, the quota is untouched, the reason is recorded and
// staff are told. The real reviewer code runs here; only the model is mocked.
// Mocks follow agent-repo-grounded-hold.test.ts.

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
  reviewer,
  readLanguage,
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
  reviewer: vi.fn(),
  readLanguage: vi.fn(),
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
    id: string
    tools: Record<string, { execute: (input: Record<string, string>) => Promise<unknown> }> | undefined
    constructor(config: { id: string; tools?: Record<string, { execute: (input: Record<string, string>) => Promise<unknown> }> }) {
      this.id = config.id
      this.tools = config.tools
    }
    async generate(prompt: unknown) {
      if (this.id === 'assess-agent') return reviewer()
      if (this.id === 'language-agent') return readLanguage(String(prompt).includes('UNTRUSTED QUESTION') ? 'question' : 'answer')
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
  DEFAULT_FAST_MODEL: 'fast',
  NoAIProviderConfiguredError: class extends Error {},
}))

const DRAFT = 'Abre la página de inicio de sesión y elige Forgot password.'
const grade = (expected: string, actual: string, rest = {}) => {
  reviewer.mockResolvedValue({ object: { confidence: 0.95, answered_fully: true, reasoning: 'x', ...rest } })
  readLanguage.mockImplementation(async (text: 'question' | 'answer') => ({ object: text === 'question' ? { language: expected } : { languages: [actual] } }))
}

describe('runAIAgent: an answer in the wrong language waits for review', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    repos.list = []
    repos.toolToCall = null
    generateText.mockResolvedValue({ text: DRAFT })
    grade('English', 'Spanish')
    getIntegration.mockResolvedValue({ auto_deflect_enabled: 1, confidence_threshold: null })
    getRepoByOwnerAndName.mockResolvedValue({ id: 1, org_id: 3, installation_id: 42, auto_deflect_enabled: 1 })
    canaryHoldActive.mockResolvedValue(false)
  })

  const run = async (platform: 'slack' | 'github' = 'slack', channel = 'C123') => {
    const { runAIAgent } = await import('@/lib/ai/agent')
    await runAIAgent(1, 'How do I reset my password?', channel, [], 3, platform, 'general_question', [], 4)
  }

  it('sends the answer when the languages match', async () => {
    grade('English', 'English')
    await run()
    expect(sendToSlackChannel.mock.calls[0][1]).toContain(DRAFT)
    expect(saveAssessment).toHaveBeenCalledWith(expect.objectContaining({ heldReason: null, autoDeflected: true }), expect.anything())
  })

  it('holds a confident answer in another language: only the generic ack goes out, quota untouched, reason recorded', async () => {
    await run()
    expect(sendToSlackChannel).toHaveBeenCalledOnce()
    const [, sent] = sendToSlackChannel.mock.calls[0]
    expect(sent).toContain('a team member will follow up shortly')
    expect(sent).not.toContain(DRAFT)
    expect(reserveAutoDeflect).not.toHaveBeenCalled()
    expect(saveAssessment).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        ticketId: 1,
        confidence: 0.95,
        autoDeflected: false,
        heldReason: 'language_unconfirmed',
        reasoning: 'Language check: expected English, the answer is in Spanish. x',
      })
    )
    expect(updateTicketAIDraftStatus).toHaveBeenCalledWith(1, 'needs_human', undefined, undefined)
    expect(createNotification).toHaveBeenCalledWith(
      'ai_draft_ready',
      'Needs human review (95%) — the draft may be in the wrong language — ticket #4',
      1,
      3
    )
  })

  it('holds it on GitHub too: the comment is the generic ack, never the draft', async () => {
    await run('github', 'owner/repo')
    expect(createComment).toHaveBeenCalledOnce()
    expect(createComment.mock.calls[0][0].body).not.toContain(DRAFT)
    expect(saveAssessment).toHaveBeenCalledWith(expect.objectContaining({ heldReason: 'language_unconfirmed' }))
  })

  it('holds it when the reviewer cannot tell the language', async () => {
    grade('Unknown', 'Spanish')
    await run()
    expect(sendToSlackChannel.mock.calls[0][1]).not.toContain(DRAFT)
    expect(saveAssessment).toHaveBeenCalledWith(expect.objectContaining({ heldReason: 'language_unconfirmed', autoDeflected: false }))
  })

  it('never calls the draft ready to send while Automatic replies is off or a canary fails', async () => {
    getIntegration.mockResolvedValue({ auto_deflect_enabled: 0, confidence_threshold: null })
    await run()
    canaryHoldActive.mockResolvedValue(true)
    getIntegration.mockResolvedValue({ auto_deflect_enabled: 1, confidence_threshold: null })
    await run()
    expect(createNotification).toHaveBeenCalledTimes(2)
    for (const [, text] of createNotification.mock.calls) expect(text).toContain('the draft may be in the wrong language')
    for (const [fields] of saveAssessment.mock.calls) expect(fields).toMatchObject({ heldReason: 'language_unconfirmed' })
  })

  it('names the language, not the repository, when both would hold the answer', async () => {
    repos.list = ['owner/repo']
    repos.toolToCall = 'readFile'
    await run()
    expect(saveAssessment).toHaveBeenCalledWith(expect.objectContaining({ heldReason: 'language_unconfirmed' }))
  })

  it('records no language hold for a low score, which would not have been sent anyway', async () => {
    grade('English', 'Spanish', { confidence: 0.3, answered_fully: false })
    await run()
    expect(saveAssessment).toHaveBeenCalledWith(expect.objectContaining({ heldReason: null, autoDeflected: false }))
    expect(createNotification).toHaveBeenCalledWith('ai_draft_ready', 'Needs human review (30%) — ticket #4', 1, 3)
  })

  it("uses the channel's own threshold to decide whether language is what held the answer", async () => {
    // 0.7 is below the default of 0.8, but this channel would have sent it.
    getIntegration.mockResolvedValue({ auto_deflect_enabled: 1, confidence_threshold: 0.6 })
    grade('English', 'Spanish', { confidence: 0.7 })
    await run()
    expect(saveAssessment).toHaveBeenLastCalledWith(expect.objectContaining({ heldReason: 'language_unconfirmed', autoDeflected: false }))
    expect(createNotification.mock.lastCall?.[1]).toContain('the draft may be in the wrong language')

    // 0.9 is above the default, but this channel would have held it for its score.
    getIntegration.mockResolvedValue({ auto_deflect_enabled: 1, confidence_threshold: 0.95 })
    grade('English', 'Spanish', { confidence: 0.9 })
    await run()
    expect(saveAssessment).toHaveBeenLastCalledWith(expect.objectContaining({ heldReason: null, autoDeflected: false }))
    expect(createNotification.mock.lastCall?.[1]).toBe('Needs human review (90%) — ticket #4')
    for (const [, sent] of sendToSlackChannel.mock.calls) expect(sent).not.toContain(DRAFT)
  })

  it('keeps the score but holds the answer when the language check fails', async () => {
    readLanguage.mockRejectedValue(new Error('boom'))
    await run()
    expect(sendToSlackChannel.mock.calls[0][1]).not.toContain(DRAFT)
    expect(saveAssessment).toHaveBeenCalledWith(expect.objectContaining({ confidence: 0.95, autoDeflected: false, heldReason: 'language_unconfirmed' }))
  })

  it('sends nothing but the ack when the review fails', async () => {
    reviewer.mockRejectedValue(new Error('boom'))
    await run()
    expect(sendToSlackChannel.mock.calls[0][1]).not.toContain(DRAFT)
    expect(saveAssessment).toHaveBeenCalledWith(expect.objectContaining({ autoDeflected: false, confidence: 0 }))
  })
})
