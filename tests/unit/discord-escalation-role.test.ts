import { describe, it, expect, vi, beforeEach } from 'vitest'

// The "needs human review" message mentions the escalation role of the Discord
// server the question came from, falling back to the platform-wide role.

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
  getDiscordGuildByGuildId,
  getTicketById,
  orgHasFeature,
} = vi.hoisted(() => ({
  sendToChannel: vi.fn(async (_channelId: string, _content: string, _orgId: number) => 'posted-id'),
  sendToTelegramChat: vi.fn(async (_chatId: string, _content: string, _orgId: number) => 'posted-id'),
  sendEmailReply: vi.fn(async (_to: string, _content: string, _orgId: number) => 'posted-id'),
  sendToGoogleChatSpace: vi.fn(async (_spaceId: string, _content: string, _orgId: number) => 'posted-id'),
  getIntegration: vi.fn(async () => null as { auto_deflect_enabled: number; confidence_threshold: number | null } | null),
  reserveAutoDeflect: vi.fn(async (_orgId: number, cb: (tx: unknown, allowed: boolean) => Promise<void>) => {
    await cb({}, true)
    return true
  }),
  updateTicketAIDraftStatus: vi.fn(),
  generateText: vi.fn(async () => ({ text: 'a high-confidence draft answer' })),
  assessAnswer: vi.fn(async () => ({ confidence: 0.95, answered_fully: true, reasoning: 'x' })),
  getDiscordGuildByGuildId: vi.fn(),
  getTicketById: vi.fn(),
  orgHasFeature: vi.fn(),
}))

vi.mock('@/lib/db/queries/discord-guilds', () => ({ getDiscordGuildByGuildId }))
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
  getTicketById,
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
vi.mock('@/lib/billing/entitlements-server', () => ({ orgHasFeature }))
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

await import('@/lib/ai/agent')

const ORG = 3

async function holdForReview() {
  const { runAIAgent } = await import('@/lib/ai/agent')
  await runAIAgent(1, 'a question', 'C123', [], ORG, 'discord', 'general_question', [], 1)
  expect(sendToChannel).toHaveBeenCalledTimes(1)
  const [, content, , , mentionRoleId] = sendToChannel.mock.calls[0] as unknown[]
  return { content: content as string, mentionRoleId }
}

describe('Discord escalation role', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    generateText.mockResolvedValue({ text: 'a low-confidence draft answer' })
    assessAnswer.mockResolvedValue({ confidence: 0.2, answered_fully: false, reasoning: 'x' })
    getIntegration.mockResolvedValue({ auto_deflect_enabled: 1, confidence_threshold: null, escalation_role_id: '111' } as never)
    getTicketById.mockResolvedValue({ id: 1, discord_guild_id: 'guild-1' })
    getDiscordGuildByGuildId.mockResolvedValue({ org_id: ORG, escalation_role_id: '222' })
    orgHasFeature.mockResolvedValue(true)
  })

  it('mentions the role set for the server', async () => {
    const sent = await holdForReview()

    expect(getDiscordGuildByGuildId).toHaveBeenCalledWith('guild-1')
    expect(sent.content).toContain('<@&222>')
    expect(sent.mentionRoleId).toBe('222')
  })

  it.each([
    ['the server has no role', () => getDiscordGuildByGuildId.mockResolvedValue({ org_id: ORG, escalation_role_id: null })],
    ['the server is not connected', () => getDiscordGuildByGuildId.mockResolvedValue(null)],
    ['the server belongs to another workspace', () => getDiscordGuildByGuildId.mockResolvedValue({ org_id: 99, escalation_role_id: '222' })],
    ['the server cannot be read', () => getDiscordGuildByGuildId.mockRejectedValue(new Error('unavailable'))],
    ['the ticket has no server', () => getTicketById.mockResolvedValue({ id: 1, discord_guild_id: null })],
  ])('uses the platform-wide role when %s', async (_name, arrange) => {
    arrange()

    const sent = await holdForReview()

    expect(sent.content).toContain('<@&111>')
    expect(sent.mentionRoleId).toBe('111')
  })

  it('mentions nobody without the escalation feature', async () => {
    orgHasFeature.mockResolvedValue(false)

    const sent = await holdForReview()

    expect(sent.content).not.toContain('<@&')
    expect(sent.mentionRoleId).toBeUndefined()
  })
})
