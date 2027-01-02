import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mintRenderToken, mintTestRenderToken } from '@/lib/widget/render-token'
import { widgetChatRequest, drain, userMsg } from './support/widget-chat-envelope'

/**
 * The chat route in test mode, with real render tokens: its own workspace
 * counters and memory, no daily-limit alert for the owner's email, and nothing
 * recorded when the reply stream fails.
 */

const W = 'e'.repeat(48)
const IP = '203.0.113.9'
const DAILY_LIMIT = 10

const h = vi.hoisted(() => ({
  rateLimitShared: vi.fn(),
  reserveGeneration: vi.fn(),
  recordDailyLimit: vi.fn(async () => {}),
  recordAnswerSources: vi.fn(async () => {}),
  stream: vi.fn(),
}))

vi.mock('@/lib/billing/usage', () => ({
  reserveGeneration: h.reserveGeneration,
  releaseGeneration: vi.fn(async () => {}),
  commitDeflection: vi.fn(async () => {}),
}))
vi.mock('@/lib/billing/entitlements-server', () => ({ orgHasFeature: vi.fn(async () => false) }))
vi.mock('@/lib/ratelimit', () => ({ rateLimitShared: h.rateLimitShared }))
vi.mock('@/lib/widget/usage-limits', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/widget/usage-limits')>()),
  recordWidgetDailyLimitEvent: h.recordDailyLimit,
}))
vi.mock('@/lib/kb/usage', () => ({
  newAnswerId: () => 'answer-1',
  countArticleUsage: vi.fn(async () => {}),
  recordAnswerSources: h.recordAnswerSources,
}))
vi.mock('@/lib/kb/review-capture', () => ({ captureUnansweredQuestion: vi.fn(async () => {}) }))
vi.mock('@/lib/kb/support/runner', () => ({ scheduleSourceSupport: vi.fn() }))
vi.mock('@/lib/db/queries/widgets', () => ({
  getOrgByWidgetToken: vi.fn(async () => ({
    id: 7,
    name: 'Acme',
    widget_token: 'e'.repeat(48),
    widget_daily_answer_limit: 10,
  })),
}))
vi.mock('@/lib/ai/models', () => ({
  chatModel: vi.fn(async () => ({ id: 'fake-model' })),
  DEFAULT_FAST_MODEL: 'fake-model',
  NoAIProviderConfiguredError: class extends Error {},
}))
vi.mock('@/lib/http/origin-guard', () => ({ verifyOriginProxy: () => null }))
vi.mock('next/server', () => ({ after: (fn: () => unknown) => void fn() }))
vi.mock('@/lib/http/client-ip', () => ({ clientIp: () => '203.0.113.9' }))
vi.mock('@/lib/ai/embed', () => ({
  embedTextWithModel: vi.fn(async () => ({ embedding: [0.1], model: 'test-embed-model' })),
}))
vi.mock('@/lib/ai/embedding-pin', () => ({ getPinnedModel: async () => 'test-embed-model' }))
vi.mock('@/lib/db/queries/kb', () => ({ getWidgetKBContext: vi.fn(async () => ({ articles: [], matched: false })) }))
vi.mock('@/lib/ai/memory', () => ({ getWidgetChatMemory: () => ({}) }))
vi.mock('@mastra/core/agent', () => ({
  Agent: class {
    async stream(query: string, options: unknown) {
      await h.stream(query, options)
      return { fullStream: new ReadableStream({ start: (c) => c.close() }) }
    }
  },
}))

const { POST } = await import('@/app/api/widget/chat/route')

async function ask(renderToken: string) {
  const res = await POST(
    widgetChatRequest({ widgetToken: W, renderToken, visitorId: 'v1', turnId: 'turn-1', messages: [userMsg('how do I export?')] })
  )
  if (res.status === 200) await drain(res)
  return res
}

const testToken = () => mintTestRenderToken(W, IP)
const visitorToken = () => mintRenderToken(W, IP)

/** Every counter answers this count against the limit it was asked about. */
const countAt = (count: number) =>
  h.rateLimitShared.mockImplementation(async (_key: string, max: number) => ({ ok: count <= max, count, resetAt: new Date(0) }))

const limitFor = (key: string) => h.rateLimitShared.mock.calls.find(([k]) => k === key)?.[1]

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv('AUTH_SECRET', '<test-auth-secret>')
  h.reserveGeneration.mockResolvedValue({ granted: true, generationId: 1 })
  countAt(1)
})

afterEach(() => vi.unstubAllEnvs())

describe('widget chat test mode: tokens', () => {
  it('answers a real test token from the address it was minted for', async () => {
    expect((await ask(testToken())).status).toBe(200)
  })

  it('refuses a test token minted for another address, before any workspace count or usage', async () => {
    expect((await ask(mintTestRenderToken(W, '198.51.100.1'))).status).toBe(403)
    // Only the general per-address limiter, which runs before the token is read.
    expect(h.rateLimitShared.mock.calls.map(([k]) => k)).toEqual([`widget-any:${IP}`])
    expect(h.reserveGeneration).not.toHaveBeenCalled()
  })
})

describe('widget chat test mode: workspace limits', () => {
  it("counts hourly and daily apart from visitors, under the owner's own daily limit", async () => {
    await ask(testToken())
    expect(limitFor('widget-test-org-hour:7')).toBeGreaterThan(0)
    expect(limitFor('widget-test-org-day:7')).toBe(DAILY_LIMIT)
    expect(limitFor('widget-org-hour:7')).toBeUndefined()
    expect(limitFor('widget-org-day:7')).toBeUndefined()
  })

  it('records no daily-limit alert, even over the limit', async () => {
    countAt(DAILY_LIMIT + 1)
    // Per-minute counters allow far more than this, so the daily one refuses.
    expect((await ask(testToken())).status).toBe(429)
    expect(h.recordDailyLimit).not.toHaveBeenCalled()
    expect(h.reserveGeneration).not.toHaveBeenCalled()
  })

  it('still records the alert for a visitor at the same count', async () => {
    countAt(DAILY_LIMIT + 1)
    expect((await ask(visitorToken())).status).toBe(429)
    expect(h.recordDailyLimit).toHaveBeenCalledWith(7, 'reached', DAILY_LIMIT, new Date(0))
  })

  it("is held to the plan's monthly allowance like any answer", async () => {
    h.reserveGeneration.mockResolvedValue({ granted: false })
    expect((await ask(testToken())).status).toBe(402)
    expect(h.stream).not.toHaveBeenCalled()
  })
})

describe('widget chat test mode: conversation and failures', () => {
  const streamOptions = () =>
    h.stream.mock.calls[0][1] as { memory: { thread: string; resource: string }; onError: () => Promise<void> }

  it("keeps the memory thread apart from a visitor's with the same id", async () => {
    await ask(testToken())
    expect(streamOptions().memory).toEqual({ thread: 'widget-test:7:v1', resource: 'widget-test:7:v1' })
    h.stream.mockClear()
    await ask(visitorToken())
    expect(streamOptions().memory).toEqual({ thread: 'widget:7:v1', resource: 'widget:7:v1' })
  })

  it('records no failed answer when a test stream errors, and does for a visitor', async () => {
    await ask(testToken())
    await streamOptions().onError()
    expect(h.recordAnswerSources).not.toHaveBeenCalled()

    h.stream.mockClear()
    await ask(visitorToken())
    h.recordAnswerSources.mockClear()
    await streamOptions().onError()
    expect(h.recordAnswerSources).toHaveBeenCalledWith(expect.objectContaining({ orgId: 7, outcome: 'failed' }))
  })
})
