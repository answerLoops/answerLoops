import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mintRenderToken, mintTestRenderToken } from '@/lib/widget/render-token'

/**
 * A test render token (the "Test your chat" panel) against the routes that
 * write or read visitor records: lead, flag and lead-signal all refuse it. The
 * tokens here are real ones, minted for the same address the request comes
 * from, so the only thing wrong with them is that they are test tokens.
 */

const h = vi.hoisted(() => ({
  rateLimitShared: vi.fn(),
  getOrgByWidgetToken: vi.fn(),
  saveWidgetLead: vi.fn(),
  getWidgetLeadId: vi.fn(),
  createAnswerFlag: vi.fn(),
  getDownFlag: vi.fn(),
  updateFlagDetails: vi.fn(),
  getLeadSignal: vi.fn(),
  getTurnAnswer: vi.fn(),
}))

vi.mock('next/server', () => ({ after: (fn: () => void) => fn() }))
vi.mock('@/lib/http/origin-guard', () => ({ verifyOriginProxy: () => null }))
vi.mock('@/lib/http/client-ip', () => ({ clientIp: () => '203.0.113.9' }))
vi.mock('@/lib/ratelimit', () => ({ rateLimitShared: h.rateLimitShared }))
vi.mock('@/lib/db/queries/widgets', () => ({ getOrgByWidgetToken: h.getOrgByWidgetToken }))
vi.mock('@/lib/billing/entitlements-server', () => ({ orgHasFeature: vi.fn(async () => true) }))
vi.mock('@/lib/db/queries/widget-leads', () => ({
  saveWidgetLead: h.saveWidgetLead,
  getWidgetLeadId: h.getWidgetLeadId,
}))
vi.mock('@/lib/db/queries/widget-answer-flags', () => ({
  FLAG_REASONS: ['other'],
  createAnswerFlag: h.createAnswerFlag,
  getDownFlag: h.getDownFlag,
  updateFlagDetails: h.updateFlagDetails,
}))
vi.mock('@/lib/widget/lead-alerts', () => ({ notifyNewWidgetLead: vi.fn() }))
vi.mock('@/lib/widget/lead-signal-stash', () => ({
  getLeadSignal: h.getLeadSignal,
  getTurnAnswer: h.getTurnAnswer,
}))

const W = 'a'.repeat(48)
const IP = '203.0.113.9'

const lead = await import('@/app/api/widget/lead/route')
const flag = await import('@/app/api/widget/flag/route')
const signal = await import('@/app/api/widget/lead-signal/route')

const call = (path: string, method: 'POST' | 'PATCH', body: Record<string, unknown>) =>
  new Request(`https://app.test/api/widget/${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ widgetToken: W, ...body }),
  })

const routes = [
  {
    name: 'POST /api/widget/lead',
    send: (renderToken: string) => lead.POST(call('lead', 'POST', { renderToken, email: 'visitor@example.com' })),
  },
  {
    name: 'POST /api/widget/flag',
    send: (renderToken: string) => flag.POST(call('flag', 'POST', { renderToken, verdict: 'down', answerToken: 'x' })),
  },
  {
    name: 'PATCH /api/widget/flag',
    send: (renderToken: string) =>
      flag.PATCH(call('flag', 'PATCH', { renderToken, flagToken: 'x', email: 'visitor@example.com' })),
  },
  {
    name: 'POST /api/widget/lead-signal',
    send: (renderToken: string) =>
      signal.POST(call('lead-signal', 'POST', { renderToken, visitorId: 'v1', turnId: 'turn-1' })),
  },
]

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv('AUTH_SECRET', '<test-auth-secret>')
  h.rateLimitShared.mockResolvedValue({ ok: true })
  h.getOrgByWidgetToken.mockResolvedValue({ id: 7, name: 'Acme', widget_lead_capture_mode: 'on-failure' })
  h.saveWidgetLead.mockResolvedValue({ isNew: false })
  h.getLeadSignal.mockReturnValue({ signal: 'none', question: '' })
  h.getTurnAnswer.mockReturnValue(null)
})

afterEach(() => vi.unstubAllEnvs())

describe.each(routes)('$name with a test render token', ({ send }) => {
  it('is refused before anything is counted, read or written', async () => {
    expect((await send(mintTestRenderToken(W, IP))).status).toBe(403)
    for (const fn of Object.values(h)) expect(fn).not.toHaveBeenCalled()
  })

  it('is refused for that reason alone: a visitor token gets past the check', async () => {
    expect((await send(mintRenderToken(W, IP))).status).not.toBe(403)
    expect(h.rateLimitShared).toHaveBeenCalled()
  })
})
