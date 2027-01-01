import { describe, it, expect, vi, beforeEach } from 'vitest'
import { widgetChatRequest, drain, userMsg } from './support/widget-chat-envelope'

/**
 * The chat route in test mode (the AI Chat page's "Test your chat" panel): the
 * token decides it, the reply is billed, and nothing is recorded about visitors.
 */

const VALID_TOKEN = 'e'.repeat(48)
const REPLY = 'Open Settings and choose Export.'

const h = vi.hoisted(() => ({
  orgHasFeature: vi.fn(async (_orgId: number, _feature: string) => true),
  setLeadSignal: vi.fn(),
  setTurnAnswer: vi.fn(),
  commitDeflection: vi.fn(async () => {}),
  rateLimitShared: vi.fn(async (_key: string) => ({ ok: true, count: 9_999, resetAt: new Date(0) })),
  countArticleUsage: vi.fn(async () => {}),
  recordAnswerSources: vi.fn(async () => {}),
  capture: vi.fn(async () => {}),
  support: vi.fn(),
  dailyEvent: vi.fn(async () => {}),
  getWidgetKBContext: vi.fn(async () => ({ articles: [] as { summary: string; answer: string; articleId?: number }[], matched: false })),
}))

vi.mock('@/lib/billing/usage', () => ({
  reserveGeneration: vi.fn(async () => ({ granted: true, generationId: 1 })),
  releaseGeneration: vi.fn(async () => {}),
  commitDeflection: h.commitDeflection,
}))
vi.mock('@/lib/billing/entitlements-server', () => ({ orgHasFeature: h.orgHasFeature }))
vi.mock('@/lib/ratelimit', () => ({ rateLimitShared: h.rateLimitShared }))
vi.mock('@/lib/kb/usage', () => ({
  newAnswerId: () => 'answer-1',
  countArticleUsage: h.countArticleUsage,
  recordAnswerSources: h.recordAnswerSources,
}))
vi.mock('@/lib/kb/review-capture', () => ({ captureUnansweredQuestion: h.capture }))
vi.mock('@/lib/kb/support/runner', () => ({ scheduleSourceSupport: h.support }))
vi.mock('@/lib/db/queries/widgets', () => ({
  getOrgByWidgetToken: vi.fn(async () => ({
    id: 7,
    name: 'Acme',
    widget_token: VALID_TOKEN,
    widget_lead_capture_mode: 'on-failure',
  })),
}))
vi.mock('@/lib/ai/models', () => ({
  chatModel: vi.fn(async () => ({ id: 'fake-model' })),
  DEFAULT_FAST_MODEL: 'fake-model',
  NoAIProviderConfiguredError: class extends Error {},
}))
vi.mock('@/lib/http/origin-guard', () => ({ verifyOriginProxy: () => null }))
vi.mock('@/lib/widget/render-token', () => ({
  verifyRenderToken: (t: unknown) => t === 'visitor',
  verifyTestRenderToken: (t: unknown) => t === 'test',
}))
vi.mock('next/server', () => ({ after: (fn: () => unknown) => void fn() }))
vi.mock('@/lib/http/client-ip', () => ({ clientIp: () => '203.0.113.9' }))
vi.mock('@/lib/ai/embed', () => ({
  embedTextWithModel: vi.fn(async () => ({ embedding: [0.1], model: 'test-embed-model' })),
}))
vi.mock('@/lib/ai/embedding-pin', () => ({ getPinnedModel: async () => 'test-embed-model' }))
vi.mock('@/lib/db/queries/kb', () => ({ getWidgetKBContext: h.getWidgetKBContext }))
vi.mock('@/lib/ai/memory', () => ({ getWidgetChatMemory: () => ({}) }))
vi.mock('@/lib/widget/lead-signal-stash', () => ({
  setLeadSignal: h.setLeadSignal,
  setTurnAnswer: h.setTurnAnswer,
}))
vi.mock('@mastra/core/agent', () => ({
  Agent: class {
    async stream(_query: string, options?: { onFinish?: (event?: { text?: string }) => void | Promise<void> }) {
      await options?.onFinish?.({ text: REPLY })
      return { fullStream: new ReadableStream({ start: (c) => c.close() }) }
    }
  },
}))

await import('@/app/api/widget/chat/route')

async function ask(renderToken: string, extra: Record<string, unknown> = {}) {
  const { POST } = await import('@/app/api/widget/chat/route')
  const res = await POST(
    widgetChatRequest({ widgetToken: VALID_TOKEN, visitorId: 'v1', turnId: 'turn-1', messages: [userMsg('how do I export?')], renderToken, ...extra })
  )
  await drain(res)
  return res
}

const keys = () => h.rateLimitShared.mock.calls.map(([k]) => k)

beforeEach(() => vi.clearAllMocks())

describe('widget chat route in test mode', () => {
  it('answers and bills, and records nothing about a visitor', async () => {
    expect((await ask('test')).status).toBe(200)
    expect(h.commitDeflection).toHaveBeenCalledWith(7, 1)
    for (const fn of [h.setLeadSignal, h.setTurnAnswer, h.countArticleUsage, h.recordAnswerSources, h.capture, h.support]) {
      expect(fn).not.toHaveBeenCalled()
    }
    expect(keys()).toContain('widget-test-org-day:7')
    expect(keys()).not.toContain('widget-org-day:7')
  })

  it('still records all of it for a visitor', async () => {
    await ask('visitor')
    for (const fn of [h.setLeadSignal, h.setTurnAnswer, h.countArticleUsage, h.recordAnswerSources, h.capture, h.support]) {
      expect(fn).toHaveBeenCalled()
    }
    expect(keys()).toContain('widget-org-day:7')
  })

  it('cannot be turned on by anything the request says', async () => {
    await ask('visitor', { test: true, testMode: true })
    expect(h.recordAnswerSources).toHaveBeenCalled()
  })

  it('refuses a token that is neither', async () => {
    expect((await ask('forged')).status).toBe(403)
  })
})
