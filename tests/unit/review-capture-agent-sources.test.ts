import { describe, it, expect, vi, beforeEach } from 'vitest'

/**
 * Review-queue capture from the two new sources, run for real with their
 * collaborators faked: Discord's /ask route and the Agent API / MCP
 * generate_answer core. The deferral is replaced by a spy that holds each task
 * until the test runs it, so the tests can tell a deferred capture from one made
 * on the reply path. Also covers the shared deferral helper itself and the
 * source on the "queue is full" warning.
 */

class NoProvider extends Error {
  skipReason = 'no_provider'
}

const h = vi.hoisted(() => ({
  deferred: [] as Array<() => Promise<void>>,
  capture: vi.fn(),
  generate: vi.fn(),
  embedText: vi.fn(),
  searchArticles: vi.fn(),
  prior: [] as Array<{ summary: string; answer: string; articleId?: number }>,
  assessment: { confidence: 0.2, answered_fully: false, reasoning: '' },
}))

const VECTOR = [0.11, 0.22, 0.33]

function common() {
  vi.doMock('@/lib/after-response', () => ({
    deferAfterResponse: (task: () => Promise<void>) => {
      h.deferred.push(task)
    },
  }))
  vi.doMock('@/lib/kb/review-capture', () => ({ captureUnansweredQuestion: h.capture }))
  vi.doMock('@mastra/core/agent', () => ({ Agent: class { generate = h.generate } }))
  vi.doMock('@/lib/ai/models', () => ({
    chatModel: async () => ({}),
    DEFAULT_CHAT_MODEL: 'default',
    NoAIProviderConfiguredError: NoProvider,
  }))
  vi.doMock('@/lib/ai/errors', () => ({ aiUnavailableMessage: () => 'AI unavailable' }))
  vi.doMock('@/lib/ai/embed', () => ({ embedText: h.embedText }))
  vi.doMock('@/lib/db/queries/kb', () => ({ searchArticles: h.searchArticles, getKBContext: async () => h.prior }))
  vi.doMock('@/lib/billing/usage', () => ({
    reserveGeneration: async () => ({ granted: true, generationId: 1 }),
    commitDeflection: async () => true,
  }))
  vi.doMock('@/lib/kb/usage', () => ({
    countArticleUsage: async () => {},
    newAnswerId: () => 'answer-1',
    recordAnswerSources: async () => {},
  }))
  vi.doMock('@/lib/kb/support/runner', () => ({ scheduleSourceSupport: vi.fn() }))
  vi.doMock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
}

async function runDeferred() {
  const tasks = h.deferred.splice(0)
  for (const t of tasks) await t()
}

beforeEach(() => {
  vi.resetModules()
  vi.clearAllMocks()
  h.deferred = []
  h.prior = []
  h.assessment = { confidence: 0.2, answered_fully: false, reasoning: '' }
  h.capture.mockResolvedValue(undefined)
  h.generate.mockResolvedValue({ text: 'the answer' })
  h.embedText.mockResolvedValue(VECTOR)
  h.searchArticles.mockResolvedValue([])
  common()
})

describe('Discord /ask', () => {
  const QUESTION = 'How do I rotate my webhook token?'

  beforeEach(() => {
    vi.doMock('@/app/api/slash/slash-auth', () => ({
      orgForBotCredential: async () => 10,
      guildBelongsToOrg: async () => true,
    }))
    vi.doMock('@/lib/billing/entitlements-server', () => ({ orgRateLimitPerMinute: async () => 50 }))
    vi.doMock('@/lib/ratelimit', () => ({ rateLimitShared: async () => ({ ok: true }) }))
  })

  async function ask() {
    const { POST } = await import('@/app/api/slash/ask/route')
    return POST(
      new Request('http://app.test/api/slash/ask', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer <bot-secret>' },
        body: JSON.stringify({ question: QUESTION, channel_id: 'c1', guild_id: '200000000000000001' }),
      })
    )
  }

  it('queues the question with the answer and the search vector when the search found no article', async () => {
    const res = await ask()
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ answer: 'the answer' })
    expect(h.deferred).toHaveLength(1)
    await runDeferred()
    expect(h.capture).toHaveBeenCalledTimes(1)
    expect(h.capture).toHaveBeenCalledWith({
      orgId: 10,
      source: 'discord',
      question: QUESTION,
      answer: 'the answer',
      embedding: VECTOR,
    })
    // The search vector is reused, not computed a second time.
    expect(h.embedText).toHaveBeenCalledTimes(1)
  })

  it('defers the capture: nothing is recorded until the deferred task runs', async () => {
    await ask()
    expect(h.capture).not.toHaveBeenCalled()
    await runDeferred()
    expect(h.capture).toHaveBeenCalledTimes(1)
  })

  it('does not capture when the search found an article', async () => {
    h.searchArticles.mockResolvedValue([{ id: 5, question: 'Rotate tokens', answer: 'Settings > Tokens' }])
    const res = await ask()
    expect(res.status).toBe(200)
    await runDeferred()
    expect(h.capture).not.toHaveBeenCalled()
  })

  it('does not capture when embedding failed, since the knowledge base was never searched', async () => {
    h.embedText.mockRejectedValue(new Error('embed down'))
    const res = await ask()
    expect(res.status).toBe(200)
    await runDeferred()
    expect(h.capture).not.toHaveBeenCalled()
  })

  it('does not capture when the search itself failed', async () => {
    h.searchArticles.mockRejectedValue(new Error('search down'))
    const res = await ask()
    expect(res.status).toBe(200)
    await runDeferred()
    expect(h.capture).not.toHaveBeenCalled()
  })

  it('does not capture when generation failed', async () => {
    h.generate.mockRejectedValue(new Error('model exploded'))
    const res = await ask()
    expect(res.status).toBe(500)
    await runDeferred()
    expect(h.capture).not.toHaveBeenCalled()
  })
})

describe('Agent API generate_answer', () => {
  const QUESTION = 'Can I export audit logs?'

  beforeEach(() => {
    vi.doMock('@/lib/db/queries/faq', () => ({ getLatestFAQ: vi.fn() }))
    vi.doMock('@/lib/db/queries/tickets', () => ({ getTickets: vi.fn(), encodeTicketCursor: vi.fn(), decodeTicketCursor: vi.fn() }))
    vi.doMock('@/lib/ingest/pipeline', () => ({ processCommunityMessage: vi.fn() }))
    vi.doMock('@/lib/ai/assess', () => ({
      assessAnswer: async () => h.assessment,
      shouldAutoDeflect: () => false,
    }))
  })

  async function generate(keyId?: number) {
    const { generateAnswerCore } = await import('@/lib/agent/core')
    return generateAnswerCore(7, { question: QUESTION }, keyId)
  }

  it('queues the question with source agent_api, the confidence and the question vector when no article matched', async () => {
    h.assessment = { confidence: 0.85, answered_fully: true, reasoning: '' }
    const res = await generate()
    expect(res.ok).toBe(true)
    expect(h.capture).not.toHaveBeenCalled()
    expect(h.deferred).toHaveLength(1)
    await runDeferred()
    expect(h.capture).toHaveBeenCalledTimes(1)
    expect(h.capture).toHaveBeenCalledWith({
      orgId: 7,
      source: 'agent_api',
      question: QUESTION,
      answer: 'the answer',
      confidence: 0.85,
      embedding: VECTOR,
    })
  })

  it('sends an empty answer when the grader did not judge it a full answer', async () => {
    h.assessment = { confidence: 0.3, answered_fully: false, reasoning: '' }
    await generate()
    await runDeferred()
    expect(h.capture).toHaveBeenCalledTimes(1)
    expect(h.capture.mock.calls[0][0].answer).toBe('')
    expect(h.capture.mock.calls[0][0].confidence).toBe(0.3)
  })

  it('never passes the API key or any caller identity, even when a key id is given', async () => {
    await generate(4242)
    await runDeferred()
    const arg = h.capture.mock.calls[0][0] as Record<string, unknown>
    expect(Object.keys(arg).sort()).toEqual(['answer', 'confidence', 'embedding', 'orgId', 'question', 'source'])
    expect(JSON.stringify(arg)).not.toContain('4242')
  })

  it('does not capture when generation failed', async () => {
    h.generate.mockRejectedValue(new Error('model exploded'))
    await expect(generate()).rejects.toThrow('model exploded')
    await runDeferred()
    expect(h.capture).not.toHaveBeenCalled()
  })

  it('does not capture when the knowledge base supplied context', async () => {
    h.prior = [{ summary: 'Audit logs', answer: 'Export from Settings', articleId: 3 }]
    const res = await generate()
    expect(res.ok).toBe(true)
    await runDeferred()
    expect(h.capture).not.toHaveBeenCalled()
  })
})

describe('deferAfterResponse', () => {
  it('hands the task to after() when inside a request scope, without running it', async () => {
    const after = vi.fn()
    vi.doUnmock('@/lib/after-response')
    vi.doMock('next/server', () => ({ after }))
    const { deferAfterResponse } = await import('@/lib/after-response')
    const task = vi.fn(async () => {})
    const timeout = vi.spyOn(globalThis, 'setTimeout')
    deferAfterResponse(task)
    expect(after).toHaveBeenCalledWith(task)
    expect(task).not.toHaveBeenCalled()
    expect(timeout).not.toHaveBeenCalled()
    timeout.mockRestore()
  })

  it('falls back to a later turn of the event loop when after() throws outside a request', async () => {
    const after = vi.fn(() => {
      throw new Error('outside request scope')
    })
    vi.doUnmock('@/lib/after-response')
    vi.doMock('next/server', () => ({ after }))
    const { deferAfterResponse } = await import('@/lib/after-response')
    const task = vi.fn(async () => {})
    deferAfterResponse(task)
    expect(after).toHaveBeenCalledTimes(1)
    expect(task).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(task).toHaveBeenCalledTimes(1))
  })

  it('is the same function the source-support runner re-exports', async () => {
    vi.doUnmock('@/lib/after-response')
    vi.doUnmock('@/lib/kb/support/runner')
    vi.doMock('next/server', () => ({ after: vi.fn() }))
    const shared = await import('@/lib/after-response')
    const runner = await import('@/lib/kb/support/runner')
    expect(runner.deferAfterResponse).toBe(shared.deferAfterResponse)
  })
})

describe('captureUnansweredQuestion when the queue is full', () => {
  it('names the source in the warning, so a full agent_api share is told apart from a full queue', async () => {
    const warn = vi.fn()
    vi.doUnmock('@/lib/kb/review-capture')
    vi.doMock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn, error: vi.fn(), debug: vi.fn() } }))
    vi.doMock('@/lib/billing/entitlements-server', () => ({ orgHasFeature: async () => true }))
    vi.doMock('@/lib/db/queries/kb-review', () => ({ recordReviewItem: async () => 'full' }))
    const { captureUnansweredQuestion } = await import('@/lib/kb/review-capture')
    await captureUnansweredQuestion({ orgId: 7, source: 'agent_api', question: 'Can I export audit logs?', answer: '', embedding: VECTOR })
    expect(warn).toHaveBeenCalledWith(
      expect.stringMatching(/review queue is full/),
      expect.objectContaining({ orgId: 7, source: 'agent_api' })
    )
  })
})
