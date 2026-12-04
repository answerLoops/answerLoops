import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * The widget API routes that require a render token (chat, lead, lead-signal,
 * flag) accept a request only when the browser reports it as the panel's own
 * same-origin fetch(), checked before the body is read or the render token is
 * looked at. A request with no fetch metadata goes on to the render token
 * check exactly as before.
 */

const h = vi.hoisted(() => ({
  verifyRenderToken: vi.fn(() => false),
}))

vi.mock('next/server', () => ({ after: (fn: () => void) => fn() }))
vi.mock('@/lib/http/origin-guard', () => ({ verifyOriginProxy: () => null }))
vi.mock('@/lib/http/client-ip', () => ({ clientIp: () => '203.0.113.7' }))
vi.mock('@/lib/ratelimit', () => ({ rateLimitShared: vi.fn(async () => ({ ok: true })) }))
vi.mock('@/lib/widget/render-token', () => ({ verifyRenderToken: h.verifyRenderToken }))
vi.mock('@/lib/db/queries/widgets', () => ({ getOrgByWidgetToken: vi.fn(async () => null) }))
vi.mock('@/lib/db/queries/widget-leads', () => ({ saveWidgetLead: vi.fn(), getWidgetLeadId: vi.fn() }))
vi.mock('@/lib/db/queries/widget-answer-flags', () => ({
  FLAG_REASONS: ['wrong_information', 'outdated', 'did_not_answer', 'other'],
  createAnswerFlag: vi.fn(),
  getDownFlag: vi.fn(),
  updateFlagDetails: vi.fn(),
}))
vi.mock('@/lib/billing/entitlements-server', () => ({ orgHasFeature: vi.fn(async () => false) }))
vi.mock('@/lib/widget/lead-notifications', () => ({ notifyNewWidgetLead: vi.fn() }))
vi.mock('@/lib/billing/usage', () => ({
  reserveGeneration: vi.fn(),
  releaseGeneration: vi.fn(),
  commitDeflection: vi.fn(),
}))
vi.mock('@/lib/ai/models', () => ({
  chatModel: vi.fn(),
  DEFAULT_FAST_MODEL: 'fake',
  NoAIProviderConfiguredError: class extends Error {},
}))
vi.mock('@/lib/ai/embed', () => ({ embedText: vi.fn() }))
vi.mock('@/lib/ai/memory', () => ({ getWidgetChatMemory: () => ({}) }))
vi.mock('@/lib/db/queries/kb', () => ({ getWidgetKBContext: vi.fn() }))
vi.mock('@/lib/db/queries/kb-review', () => ({ recordReviewItem: vi.fn() }))

const WIDGET_TOKEN = 'c'.repeat(48)

const PANEL_FETCH = { 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty' }
const CROSS_SITE_FETCH = { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty' }
const SAME_SITE_FETCH = { 'sec-fetch-site': 'same-site', 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty' }
const FORM_POST = { 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' }

type Handler = (request: Request) => Promise<Response>

const ROUTES: { name: string; path: string; load: () => Promise<Handler>; method: string; body: unknown }[] = [
  {
    name: 'chat',
    path: '/api/widget/chat',
    method: 'POST',
    load: async () => (await import('@/app/api/widget/chat/route')).POST as unknown as Handler,
    body: {
      method: 'agent/run',
      params: { agentId: 'default' },
      body: {
        threadId: 't',
        runId: 'r',
        tools: [],
        context: [],
        messages: [{ id: 'm1', role: 'user', content: 'hi' }],
        forwardedProps: { widgetToken: WIDGET_TOKEN, renderToken: '<render-token>', visitorId: 'v1' },
      },
    },
  },
  {
    name: 'lead',
    path: '/api/widget/lead',
    method: 'POST',
    load: async () => (await import('@/app/api/widget/lead/route')).POST,
    body: { widgetToken: WIDGET_TOKEN, renderToken: '<render-token>', email: 'visitor@example.com' },
  },
  {
    name: 'lead-signal',
    path: '/api/widget/lead-signal',
    method: 'POST',
    load: async () => (await import('@/app/api/widget/lead-signal/route')).POST,
    body: { widgetToken: WIDGET_TOKEN, renderToken: '<render-token>', visitorId: 'v1', turnId: 't1' },
  },
  {
    name: 'flag (POST)',
    path: '/api/widget/flag',
    method: 'POST',
    load: async () => (await import('@/app/api/widget/flag/route')).POST,
    body: { widgetToken: WIDGET_TOKEN, renderToken: '<render-token>' },
  },
  {
    name: 'flag (PATCH)',
    path: '/api/widget/flag',
    method: 'PATCH',
    load: async () => (await import('@/app/api/widget/flag/route')).PATCH,
    body: { widgetToken: WIDGET_TOKEN, renderToken: '<render-token>' },
  },
]

function request(path: string, method: string, body: unknown, headers: Record<string, string>) {
  return new Request(`https://app.test${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  })
}

// Load these once while the file is collected. Cold-loading them can take
// several seconds on a busy machine, and inside the first test that load
// counts against the test's 5s timeout. Later imports in this file reuse the
// packages loaded here.
await import('@/app/api/widget/chat/route')
await import('@/app/api/widget/lead/route')
await import('@/app/api/widget/lead-signal/route')
await import('@/app/api/widget/flag/route')

beforeEach(() => {
  vi.clearAllMocks()
  h.verifyRenderToken.mockReturnValue(false)
})

describe.each(ROUTES)('$name route and fetch metadata', ({ path, method, load, body }) => {
  it('declines a cross-site call before reading the body or checking the render token', async () => {
    const handler = await load()
    const req = request(path, method, body, CROSS_SITE_FETCH)
    const res = await handler(req)
    expect(res.status).toBe(403)
    expect(req.bodyUsed).toBe(false)
    expect(h.verifyRenderToken).not.toHaveBeenCalled()
  })

  it('declines a call from a same-site subdomain and a same-origin form post', async () => {
    const handler = await load()
    for (const headers of [SAME_SITE_FETCH, FORM_POST]) {
      const res = await handler(request(path, method, body, headers))
      expect(res.status).toBe(403)
    }
    expect(h.verifyRenderToken).not.toHaveBeenCalled()
  })

  it('passes the panel\'s same-origin fetch() on to the render token check', async () => {
    const handler = await load()
    await handler(request(path, method, body, PANEL_FETCH))
    expect(h.verifyRenderToken).toHaveBeenCalled()
  })

  it('passes a call with no fetch metadata on to the render token check, as before', async () => {
    const handler = await load()
    await handler(request(path, method, body, {}))
    expect(h.verifyRenderToken).toHaveBeenCalled()
  })
})
