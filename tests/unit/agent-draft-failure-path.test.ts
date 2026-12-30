import { describe, it, expect, vi, beforeEach } from 'vitest'

// runAIAgent used to log any failure other than "no AI provider" and return,
// leaving the ticket's draft pending for the sweep to retry for a day. Both
// of its failure paths (the drafted answer and the bug/feature-request
// acknowledgment) now record the failure, which bounds the retries and
// hands the ticket to a person in the end. A missing provider keeps its own
// handling. This drives the real runAIAgent with its collaborators mocked.

const m = vi.hoisted(() => ({
  generate: vi.fn(async (_messages: unknown): Promise<{ text: string }> => ({ text: 'answer' })),
  recordAIDraftFailure: vi.fn(async (_p: unknown) => undefined),
  updateTicketAIDraftStatus: vi.fn(async (..._args: unknown[]) => undefined),
  createNotification: vi.fn(async (..._args: unknown[]) => undefined),
  NoAIProviderConfiguredError: class NoAIProviderConfiguredError extends Error {
    skipReason = 'ai_unavailable'
  },
}))

vi.mock('@mastra/core/agent', () => ({
  Agent: class {
    generate = m.generate
  },
}))
vi.mock('@mastra/core/tools', () => ({ createTool: vi.fn((t) => t) }))
vi.mock('@/lib/ai/models', () => ({ chatModel: vi.fn(async () => ({})), DEFAULT_CHAT_MODEL: 'm', NoAIProviderConfiguredError: m.NoAIProviderConfiguredError }))
vi.mock('@/lib/github/tools', () => ({ searchCode: vi.fn(), readFile: vi.fn(), listFiles: vi.fn() }))
vi.mock('@/lib/github/app', () => ({ getConfiguredRepos: vi.fn(async () => []) }))
vi.mock('@/lib/db/queries/tickets', () => ({
  claimAIDraftTransition: vi.fn(async () => ({ ticket: {}, previous: {}, sendingSince: new Date() })),
  restoreAIDraftClaim: vi.fn(async () => true),
  updateTicketAIDraft: vi.fn(async () => undefined),
  updateTicketAIDraftStatus: m.updateTicketAIDraftStatus,
  getTicketById: vi.fn(async () => ({ ai_draft_status: 'pending' })),
  recordAnswerLoopsReply: vi.fn(async () => true),
}))
vi.mock('@/lib/db/queries/notifications', () => ({ createNotification: m.createNotification }))
vi.mock('@/lib/db/queries/assessments', () => ({ saveAssessment: vi.fn(async () => undefined) }))
vi.mock('@/lib/db/queries/feedback', () => ({ mapAnswerMessage: vi.fn() }))
vi.mock('@/lib/db/queries/csat', () => ({ mapCsatMessage: vi.fn() }))
vi.mock('@/lib/ai/assess', () => ({
  assessAnswer: vi.fn(async () => ({ confidence: 0.2, answered_fully: false, reasoning: 'r' })),
  shouldAutoDeflect: vi.fn(() => false),
  AUTO_DEFLECT_THRESHOLD: 0.85,
  ASSESS_MODEL: 'm',
}))
vi.mock('@/lib/channels/post-reply', () => ({ postReply: vi.fn(async () => null), postReplyToGithub: vi.fn(), sendKeepAlive: vi.fn() }))
vi.mock('@/lib/billing/usage', () => ({ reserveAutoDeflect: vi.fn() }))
vi.mock('@/lib/billing/entitlements-server', () => ({ orgHasFeature: vi.fn(async () => false) }))
vi.mock('@/lib/kb/review-capture', () => ({ captureUnansweredQuestion: vi.fn(async () => undefined) }))
vi.mock('@/lib/db/queries/integrations', () => ({ getIntegration: vi.fn(async () => ({ auto_deflect_enabled: 0 })) }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('@/lib/ai/workaround', () => ({ pickWorkaround: vi.fn(async () => null) }))
vi.mock('@/lib/kb/usage', () => ({ countArticleUsage: vi.fn(), newAnswerId: () => 'answer-id', recordAnswerSources: vi.fn() }))
vi.mock('@/lib/kb/support/runner', () => ({ scheduleSourceSupport: vi.fn() }))
vi.mock('@/lib/ai/draft-failure', () => ({ recordAIDraftFailure: m.recordAIDraftFailure }))

import { runAIAgent } from '@/lib/ai/agent'

const run = (category: 'how_to' | 'bug') =>
  runAIAgent(5, 'How do I reset my password?', 'C1', [], 1, 'discord', category, [] as never, 7)

beforeEach(() => {
  vi.clearAllMocks()
  m.generate.mockImplementation(async () => ({ text: 'answer' }))
})

describe('runAIAgent records a failed draft instead of leaving it pending', () => {
  it('records a model failure with the ticket, org, number and error', async () => {
    const err = Object.assign(new Error('service unavailable'), { statusCode: 503 })
    m.generate.mockRejectedValueOnce(err)
    await run('how_to')

    expect(m.recordAIDraftFailure).toHaveBeenCalledTimes(1)
    expect(m.recordAIDraftFailure).toHaveBeenCalledWith({ ticketId: 5, orgId: 1, orgTicketNumber: 7, error: err })
  })

  it('records a failure on the bug/feature-request path too', async () => {
    const err = new Error('notification insert failed')
    m.createNotification.mockRejectedValueOnce(err)
    await run('bug')

    expect(m.recordAIDraftFailure).toHaveBeenCalledWith({ ticketId: 5, orgId: 1, orgTicketNumber: 7, error: err })
  })

  it('leaves a missing provider to its own needs_human handling', async () => {
    m.generate.mockRejectedValueOnce(new m.NoAIProviderConfiguredError('no provider'))
    await run('how_to')

    expect(m.recordAIDraftFailure).not.toHaveBeenCalled()
    expect(m.updateTicketAIDraftStatus).toHaveBeenCalledWith(5, 'needs_human', undefined, 'ai_unavailable')
  })

  it('records nothing when the draft succeeds', async () => {
    await run('how_to')
    expect(m.recordAIDraftFailure).not.toHaveBeenCalled()
  })
})

describe('runAIAgent when the ticket cannot be read first', () => {
  it('drafts and sends nothing', async () => {
    const tickets = await import('@/lib/db/queries/tickets')
    const posts = await import('@/lib/channels/post-reply')
    vi.mocked(tickets.getTicketById).mockRejectedValueOnce(new Error('connection reset'))
    await run('how_to')

    expect(m.generate).not.toHaveBeenCalled()
    expect(vi.mocked(posts.postReply)).not.toHaveBeenCalled()
    expect(m.updateTicketAIDraftStatus).not.toHaveBeenCalled()
  })
})
