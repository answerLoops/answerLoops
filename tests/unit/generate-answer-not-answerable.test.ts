import { describe, it, expect, vi, beforeEach } from 'vitest'
import fs from 'fs'
import path from 'path'

/**
 * Bug reports and feature requests are not answered from the knowledge base on
 * the instant-answer paths (generate_answer / Agent API and Discord /ask), the
 * same rule the ticket pipeline already applies. The triage step is mocked
 * here, not lib/ai/answerable, so the real classification wrapper, the
 * category check and the reply text are all exercised.
 */

const h = vi.hoisted(() => {
  class NoAIProviderConfiguredError extends Error {}
  return {
    NoAIProviderConfiguredError,
    triage: vi.fn(),
    generate: vi.fn(),
    getKBContext: vi.fn(),
    searchArticles: vi.fn(),
    reserveGeneration: vi.fn(),
    commitDeflection: vi.fn(),
    countArticleUsage: vi.fn(),
    recordAnswerSources: vi.fn(),
    scheduleSourceSupport: vi.fn(),
    assessAnswer: vi.fn(),
    captureUnanswered: vi.fn(),
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  }
})

// Load these once while the file is collected. Cold-loading them can take
// several seconds on a busy machine, and inside the first test that load
// counts against the test's 5s timeout. Later imports reuse what loaded here.
await import('@/lib/agent/core')
await import('@/app/api/slash/ask/route')

function triageResult(category: string) {
  return { category, severity_score: 0.5, summary: 's', suggested_priority: 'medium', reasoning: 'r' }
}

beforeEach(() => {
  vi.resetModules()
  vi.clearAllMocks()

  h.getKBContext.mockResolvedValue([
    { articleId: 1, summary: 'Reset password', answer: 'Use Settings, then Security.' },
  ])
  h.searchArticles.mockResolvedValue([{ id: 1, question: 'Reset password', answer: 'Use Settings, then Security.' }])
  h.reserveGeneration.mockResolvedValue({ granted: true, generationId: 1 })
  h.commitDeflection.mockResolvedValue(true)
  h.countArticleUsage.mockResolvedValue(undefined)
  h.recordAnswerSources.mockResolvedValue(undefined)
  h.assessAnswer.mockResolvedValue({ confidence: 0.95, answered_fully: true, language_confirmed: true, reasoning: 'ok' })
  h.generate.mockResolvedValue({ text: 'Use Settings, then Security.' })
  h.captureUnanswered.mockResolvedValue(undefined)

  vi.doMock('@/lib/ai/triage', () => ({ triageMessage: h.triage }))
  vi.doMock('@mastra/core/agent', () => ({ Agent: class { generate = h.generate } }))
  vi.doMock('@/lib/ai/models', () => ({
    chatModel: async () => ({}),
    DEFAULT_CHAT_MODEL: 'default',
    DEFAULT_FAST_MODEL: 'fast',
    NoAIProviderConfiguredError: h.NoAIProviderConfiguredError,
  }))
  vi.doMock('@/lib/ai/embed', () => ({ embedText: async () => [0.1] }))
  vi.doMock('@/lib/db/queries/kb', () => ({ searchArticles: h.searchArticles, getKBContext: h.getKBContext }))
  vi.doMock('@/lib/db/queries/faq', () => ({ getLatestFAQ: vi.fn() }))
  vi.doMock('@/lib/db/queries/tickets', () => ({ getTickets: vi.fn(), encodeTicketCursor: vi.fn(), decodeTicketCursor: vi.fn() }))
  vi.doMock('@/lib/ingest/pipeline', () => ({ processCommunityMessage: vi.fn() }))
  vi.doMock('@/lib/billing/usage', () => ({
    reserveGeneration: h.reserveGeneration,
    commitDeflection: h.commitDeflection,
  }))
  vi.doMock('@/lib/kb/usage', () => ({
    countArticleUsage: h.countArticleUsage,
    newAnswerId: () => '2f1c9a7e-6b1d-4e0a-9a52-0c3d1a7b8e44',
    recordAnswerSources: h.recordAnswerSources,
  }))
  vi.doMock('@/lib/kb/support/runner', () => ({ scheduleSourceSupport: h.scheduleSourceSupport }))
  vi.doMock('@/lib/ai/assess', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/lib/ai/assess')>()),
    assessAnswer: h.assessAnswer,
  }))
  vi.doMock('@/lib/logger', () => ({ logger: h.logger }))
  // Run deferred work straight away so the review-queue capture is observable.
  vi.doMock('@/lib/after-response', () => ({ deferAfterResponse: (task: () => Promise<void>) => { void task() } }))
  vi.doMock('@/lib/kb/review-capture', () => ({ captureUnansweredQuestion: h.captureUnanswered }))
  // Discord /ask gates
  vi.doMock('@/lib/ratelimit', () => ({ rateLimitShared: async () => ({ ok: true }) }))
  vi.doMock('@/lib/billing/entitlements-server', () => ({ orgHasFeature: async () => true, orgRateLimitPerMinute: async () => 100 }))
  vi.doMock('@/app/api/slash/slash-auth', () => ({
    orgForBotCredential: async () => 7,
    guildBelongsToOrg: async () => true,
  }))
})

async function generateAnswer(question = 'The export button crashes the page') {
  const { generateAnswerCore } = await import('@/lib/agent/core')
  return generateAnswerCore(7, { question })
}

async function askDiscord(question = 'The export button crashes the page') {
  const { POST } = await import('@/app/api/slash/ask/route')
  return POST(new Request('https://x.test/api/slash/ask', {
    method: 'POST',
    body: JSON.stringify({ question, channel_id: 'c', guild_id: '123' }),
  }))
}

describe('generate_answer declines bug reports and feature requests', () => {
  it.each(['bug', 'feature_request'] as const)('%s: returns the decline reply without generating, grading, billing or recording', async (category) => {
    h.triage.mockResolvedValue(triageResult(category))
    const { notAnswerableReply } = await import('@/lib/ai/answerable')

    const result = await generateAnswer()

    expect(result).toEqual({
      ok: true,
      data: {
        answer: notAnswerableReply(category, 'agent_api'),
        confidence: 0,
        answered_fully: false,
        high_confidence: false,
        category,
      },
    })
    // Classified with the asker's question and org.
    expect(h.triage).toHaveBeenCalledWith('The export button crashes the page', 7)
    // The quota is still reserved before any model work.
    expect(h.reserveGeneration).toHaveBeenCalledTimes(1)
    expect(h.generate).not.toHaveBeenCalled()
    expect(h.assessAnswer).not.toHaveBeenCalled()
    expect(h.commitDeflection).not.toHaveBeenCalled()
    expect(h.countArticleUsage).not.toHaveBeenCalled()
    expect(h.recordAnswerSources).not.toHaveBeenCalled()
    expect(h.scheduleSourceSupport).not.toHaveBeenCalled()
  })

  it.each(['how_to', 'documentation', 'general_question'] as const)('%s: answers normally and reports the category', async (category) => {
    h.triage.mockResolvedValue(triageResult(category))

    const result = await generateAnswer('How do I reset my password?')

    expect(result).toEqual({
      ok: true,
      data: {
        answer: 'Use Settings, then Security.',
        confidence: 95,
        answered_fully: true,
        high_confidence: true,
        category,
      },
    })
    expect(h.generate).toHaveBeenCalledTimes(1)
    expect(h.assessAnswer).toHaveBeenCalledTimes(1)
    expect(h.commitDeflection).toHaveBeenCalledTimes(1)
    expect(h.recordAnswerSources).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'generated' }))
    expect(h.scheduleSourceSupport).toHaveBeenCalledTimes(1)
  })

  it('answers normally with a null category when classification fails, and logs the failure', async () => {
    h.triage.mockRejectedValue(new Error('triage model timed out'))

    const result = await generateAnswer('How do I reset my password?')

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.data.category).toBeNull()
    expect(result.data.answer).toBe('Use Settings, then Security.')
    expect(h.generate).toHaveBeenCalledTimes(1)
    expect(h.logger.error).toHaveBeenCalledWith(
      expect.stringMatching(/classification failed/),
      expect.objectContaining({ module: 'ai/answerable', orgId: 7 })
    )
  })

  it('does not log a missing AI provider during classification', async () => {
    h.triage.mockRejectedValue(new h.NoAIProviderConfiguredError('no provider'))

    const result = await generateAnswer('How do I reset my password?')

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.data.category).toBeNull()
    expect(h.logger.error).not.toHaveBeenCalled()
  })
})

describe('Discord /ask declines bug reports and feature requests', () => {
  it.each(['bug', 'feature_request'] as const)('%s: replies with the Discord decline text and generates nothing', async (category) => {
    h.triage.mockResolvedValue(triageResult(category))
    const { notAnswerableReply } = await import('@/lib/ai/answerable')

    const res = await askDiscord()

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ answer: notAnswerableReply(category, 'discord') })
    expect(h.triage).toHaveBeenCalledWith('The export button crashes the page', 7)
    expect(h.reserveGeneration).toHaveBeenCalledTimes(1)
    expect(h.generate).not.toHaveBeenCalled()
    expect(h.commitDeflection).not.toHaveBeenCalled()
    expect(h.countArticleUsage).not.toHaveBeenCalled()
    expect(h.recordAnswerSources).not.toHaveBeenCalled()
    expect(h.scheduleSourceSupport).not.toHaveBeenCalled()
  })

  it('how_to: answers as before', async () => {
    h.triage.mockResolvedValue(triageResult('how_to'))

    const res = await askDiscord('How do I reset my password?')

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ answer: 'Use Settings, then Security.' })
    expect(h.generate).toHaveBeenCalledTimes(1)
    expect(h.commitDeflection).toHaveBeenCalledTimes(1)
    expect(h.recordAnswerSources).toHaveBeenCalledWith(expect.objectContaining({ surface: 'discord', outcome: 'generated' }))
  })
})

describe('declined questions stay out of the review queue', () => {
  // With no matching article, an answered question is queued for review. A
  // declined bug report is not a knowledge-base gap, so it must not be.
  beforeEach(() => {
    h.getKBContext.mockResolvedValue([])
    h.searchArticles.mockResolvedValue([])
  })

  it('generate_answer queues an unmatched how_to question but not a bug report', async () => {
    h.triage.mockResolvedValue(triageResult('how_to'))
    await generateAnswer('How do I reset my password?')
    expect(h.captureUnanswered).toHaveBeenCalledWith(expect.objectContaining({ orgId: 7, source: 'agent_api' }))

    h.captureUnanswered.mockClear()
    h.triage.mockResolvedValue(triageResult('bug'))
    await generateAnswer()
    expect(h.captureUnanswered).not.toHaveBeenCalled()
  })

  it('Discord /ask queues an unmatched how_to question but not a feature request', async () => {
    h.triage.mockResolvedValue(triageResult('how_to'))
    await askDiscord('How do I reset my password?')
    expect(h.captureUnanswered).toHaveBeenCalledWith(expect.objectContaining({ orgId: 7, source: 'discord' }))

    h.captureUnanswered.mockClear()
    h.triage.mockResolvedValue(triageResult('feature_request'))
    await askDiscord('Please add dark mode')
    expect(h.captureUnanswered).not.toHaveBeenCalled()
  })
})

describe('notAnswerableReply', () => {
  it('gives distinct text for each category and surface', async () => {
    const { notAnswerableReply } = await import('@/lib/ai/answerable')
    const texts = [
      notAnswerableReply('bug', 'agent_api'),
      notAnswerableReply('bug', 'discord'),
      notAnswerableReply('feature_request', 'agent_api'),
      notAnswerableReply('feature_request', 'discord'),
    ]
    expect(new Set(texts).size).toBe(4)
  })

  it('names the kind of message it declined', async () => {
    const { notAnswerableReply } = await import('@/lib/ai/answerable')
    for (const surface of ['agent_api', 'discord'] as const) {
      expect(notAnswerableReply('bug', surface)).toMatch(/bug report/)
      expect(notAnswerableReply('bug', surface)).not.toMatch(/feature request/)
      expect(notAnswerableReply('feature_request', surface)).toMatch(/feature request/)
      expect(notAnswerableReply('feature_request', surface)).not.toMatch(/bug report/)
    }
  })

  it('points API callers to a ticket, and Discord askers to the team without one', async () => {
    const { notAnswerableReply } = await import('@/lib/ai/answerable')
    for (const category of ['bug', 'feature_request'] as const) {
      expect(notAnswerableReply(category, 'agent_api')).toMatch(/ticket/i)
      expect(notAnswerableReply(category, 'discord')).not.toMatch(/ticket/i)
    }
  })
})

describe('the answers response schema documents category', () => {
  const CATEGORIES = ['bug', 'documentation', 'feature_request', 'general_question', 'how_to']

  type Schema = { type?: string | string[]; nullable?: boolean; enum?: (string | null)[] }
  function categorySchema(spec: unknown): Schema {
    const s = spec as {
      paths: Record<string, { post: { responses: Record<string, { content: Record<string, { schema: { properties: Record<string, Schema> } }> }> } }>
    }
    return s.paths['/api/v1/agent/answers'].post.responses['200'].content['application/json'].schema.properties.category
  }

  function expectNullableCategoryEnum(schema: Schema | undefined) {
    expect(schema).toBeDefined()
    const types = Array.isArray(schema!.type) ? schema!.type : [schema!.type]
    expect(types).toContain('string')
    // Either the 3.0 `nullable` flag or the 3.1 `type: [..., 'null']` form.
    expect(schema!.nullable === true || types.includes('null')).toBe(true)
    expect((schema!.enum ?? []).filter((v) => v !== null).sort()).toEqual(CATEGORIES)
  }

  it('in the live spec', async () => {
    const { buildAgentOpenApiSpec } = await import('@/lib/agent/openapi-spec')
    expectNullableCategoryEnum(categorySchema(buildAgentOpenApiSpec()))
  })

  it('in the docs reference copy', () => {
    const committed = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'content/docs/reference/api/openapi.json'), 'utf-8'))
    expectNullableCategoryEnum(categorySchema(committed))
  })
})
