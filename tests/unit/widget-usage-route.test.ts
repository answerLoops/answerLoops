import { beforeEach, describe, expect, it, vi } from 'vitest'

/** POST /api/widget/usage: daily totals for the instance's own site chat only. */

const h = vi.hoisted(() => ({
  countWidgetUsage: vi.fn(),
  rateLimitShared: vi.fn(),
  siteChatWidgetId: vi.fn(),
}))

vi.mock('@/lib/db/queries/widget-usage', () => ({ countWidgetUsage: h.countWidgetUsage }))
vi.mock('@/lib/ratelimit', () => ({ rateLimitShared: h.rateLimitShared }))
vi.mock('@/lib/site', () => ({ siteChatWidgetId: h.siteChatWidgetId }))
vi.mock('@/lib/http/origin-guard', () => ({ verifyOriginProxy: () => null }))
vi.mock('@/lib/http/client-ip', () => ({ clientIp: () => '203.0.113.9' }))
vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }))

const SITE = 'our-site'
const valid = { widgetId: SITE, event: 'opened', area: 'docs' }

async function post(body: unknown, headers: Record<string, string> = {}) {
  const { POST } = await import('@/app/api/widget/usage/route')
  return POST(
    new Request('https://app.test/api/widget/usage', {
      method: 'POST',
      headers,
      body: typeof body === 'string' ? body : JSON.stringify(body),
    })
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  h.siteChatWidgetId.mockReturnValue(SITE)
  h.rateLimitShared.mockResolvedValue({ ok: true })
  h.countWidgetUsage.mockResolvedValue(undefined)
})

describe('POST /api/widget/usage', () => {
  it('counts a step of the site chat', async () => {
    expect((await post(valid)).status).toBe(204)
    expect(h.countWidgetUsage).toHaveBeenCalledWith('docs', 'opened')
  })

  it('ignores any other widget', async () => {
    expect((await post({ ...valid, widgetId: 'a-customer' })).status).toBe(204)
    expect(h.countWidgetUsage).not.toHaveBeenCalled()
  })

  it('counts nothing when the instance has no site chat', async () => {
    h.siteChatWidgetId.mockReturnValue('')
    expect((await post({ ...valid, widgetId: '' })).status).toBe(204)
    expect(h.countWidgetUsage).not.toHaveBeenCalled()
  })

  it.each([
    ['an unknown event', { ...valid, event: 'clicked' }, 400],
    ['an unknown area', { ...valid, area: 'blog' }, 400],
    ['a body that is not JSON', 'nope', 400],
    ['a JSON null', 'null', 400],
    ['an oversized body', { ...valid, pad: 'x'.repeat(2000) }, 413],
  ])('refuses %s', async (_name, body, status) => {
    expect((await post(body)).status).toBe(status)
    expect(h.countWidgetUsage).not.toHaveBeenCalled()
  })

  it('refuses a call from another site', async () => {
    expect((await post(valid, { 'sec-fetch-site': 'cross-site' })).status).toBe(403)
    expect(h.countWidgetUsage).not.toHaveBeenCalled()
  })

  it('is rate limited', async () => {
    h.rateLimitShared.mockResolvedValue({ ok: false })
    expect((await post(valid)).status).toBe(429)
    expect(h.countWidgetUsage).not.toHaveBeenCalled()
  })

  it('answers 503 when the count cannot be saved', async () => {
    h.countWidgetUsage.mockRejectedValue(new Error('down'))
    expect((await post(valid)).status).toBe(503)
  })
})
