import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * The widget panel page (app/widget/[widgetToken]/page.tsx) and the browser's
 * fetch metadata. On a listed domain the page renders, and mints a render
 * token, only for an iframe navigation; on this instance's own host it also
 * renders as its own tab. A browser that sends no fetch metadata is decided by
 * the Referer check alone, as before.
 */

const h = vi.hoisted(() => ({
  getOrgByWidgetToken: vi.fn(),
  rateLimitShared: vi.fn(),
  mayOpenOnOwnHost: vi.fn(),
  mintRenderToken: vi.fn(),
  headers: new Map<string, string>(),
}))

vi.mock('next/headers', () => ({ headers: async () => ({ get: (k: string) => h.headers.get(k.toLowerCase()) ?? null }) }))
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND')
  },
}))
vi.mock('@/lib/db/queries/widgets', () => ({ getOrgByWidgetToken: h.getOrgByWidgetToken }))
vi.mock('@/lib/billing/entitlements-server', () => ({ orgHasFeature: vi.fn(async () => false) }))
vi.mock('@/lib/db/queries/widget-logos', () => ({ getWidgetLogoVersion: vi.fn(async () => null) }))
vi.mock('@/lib/ratelimit', () => ({ rateLimitShared: h.rateLimitShared }))
vi.mock('@/lib/http/client-ip', () => ({ clientIp: () => '203.0.113.9' }))
vi.mock('@/lib/widget/own-host-embed', () => ({ mayOpenOnOwnHost: h.mayOpenOnOwnHost }))
vi.mock('@/lib/widget/render-token', () => ({ mintRenderToken: h.mintRenderToken }))
vi.mock('@/app/widget/[widgetToken]/widget-chat', () => ({ WidgetChat: () => null }))
vi.mock('@/app/widget/[widgetToken]/embed-refused', () => ({ EmbedRefused: () => null }))

const TOKEN = 'e7'.repeat(24)
const SELF = 'app.test'
const CUSTOMER = 'acme.test'

function orgWith(allowed: string | null) {
  return {
    id: 7,
    name: 'Acme',
    widget_token: TOKEN,
    widget_slug: null,
    widget_allowed_origins: allowed,
    widget_lead_capture_mode: 'on-failure',
    widget_answer_scope: 'general',
    widget_guidance: null,
    widget_daily_answer_limit: null,
    widget_appearance: { title: null, welcome: null, brandColor: null, starterQuestions: [], starterEnabled: true },
  }
}

async function renderPage() {
  const { default: WidgetPage } = await import('@/app/widget/[widgetToken]/page')
  const element = (await WidgetPage({ params: Promise.resolve({ widgetToken: TOKEN }) })) as {
    props: Record<string, unknown>
  }
  return element.props
}

function fetchMetadata(dest: string | null, mode: string | null, site: string | null) {
  for (const [name, value] of [
    ['sec-fetch-dest', dest],
    ['sec-fetch-mode', mode],
    ['sec-fetch-site', site],
  ] as const) {
    if (value === null) h.headers.delete(name)
    else h.headers.set(name, value)
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.resetModules()
  for (const name of ['WIDGET_LIMIT_LOADS_PER_ADDRESS_PER_MINUTE', 'WIDGET_LIMIT_LOADS_PER_WIDGET_PER_MINUTE']) {
    vi.stubEnv(name, '')
  }
  h.headers.clear()
  h.headers.set('referer', `https://${CUSTOMER}/help`)
  h.headers.set('host', SELF)
  h.rateLimitShared.mockResolvedValue({ ok: true })
  h.mayOpenOnOwnHost.mockResolvedValue(false)
  h.mintRenderToken.mockReturnValue('<render-token>')
  h.getOrgByWidgetToken.mockResolvedValue(orgWith(CUSTOMER))
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('widget page on a listed domain', () => {
  it('renders the chat and mints a render token for an iframe navigation', async () => {
    fetchMetadata('iframe', 'navigate', 'cross-site')
    const props = await renderPage()
    expect(props.renderToken).toBe('<render-token>')
    expect(h.mintRenderToken).toHaveBeenCalledWith(TOKEN, '203.0.113.9')
  })

  it('shows the not-embedded notice and mints no token for a top-level document', async () => {
    fetchMetadata('document', 'navigate', 'cross-site')
    const props = await renderPage()
    expect(props.reason).toBe('not-embedded')
    expect(props.origin).toBe(CUSTOMER)
    expect(h.mintRenderToken).not.toHaveBeenCalled()
    // Declined before a render is counted.
    expect(h.rateLimitShared).not.toHaveBeenCalled()
  })

  it('mints no token for a fetch() of the page', async () => {
    fetchMetadata('empty', 'cors', 'cross-site')
    const props = await renderPage()
    expect(props.reason).toBe('not-embedded')
    expect(h.mintRenderToken).not.toHaveBeenCalled()
  })

  it('decides on the Referer alone when the browser sends no fetch metadata', async () => {
    fetchMetadata(null, null, null)
    const props = await renderPage()
    expect(props.renderToken).toBe('<render-token>')
  })

  it('keeps the existing refusal for a site that is not listed, whatever the fetch metadata', async () => {
    h.headers.set('referer', 'https://other.test/')
    fetchMetadata('iframe', 'navigate', 'cross-site')
    const props = await renderPage()
    expect(props.reason).toBe('origin-not-allowed')
    expect(h.mintRenderToken).not.toHaveBeenCalled()
  })
})

describe('widget page on this instance\'s own host', () => {
  beforeEach(() => {
    h.headers.set('referer', `https://${SELF}/settings`)
    h.mayOpenOnOwnHost.mockResolvedValue(true)
  })

  it('renders the Settings preview opened as its own tab', async () => {
    fetchMetadata('document', 'navigate', 'same-origin')
    const props = await renderPage()
    expect(props.renderToken).toBe('<render-token>')
    expect(props.isSelfPreview).toBe(true)
  })

  it('renders the widget embedded in our own pages', async () => {
    h.headers.set('referer', `https://${SELF}/pricing`)
    fetchMetadata('iframe', 'navigate', 'same-origin')
    const props = await renderPage()
    expect(props.renderToken).toBe('<render-token>')
  })

  it('mints no token for a fetch() of the page', async () => {
    fetchMetadata('empty', 'cors', 'same-origin')
    const props = await renderPage()
    expect(props.reason).toBe('not-embedded')
    expect(h.mintRenderToken).not.toHaveBeenCalled()
  })

  it('applies the listed-domain rule when the widget lists this host but may not open here as a preview', async () => {
    h.mayOpenOnOwnHost.mockResolvedValue(false)
    h.getOrgByWidgetToken.mockResolvedValue(orgWith(`${CUSTOMER}\n${SELF}`))
    fetchMetadata('document', 'navigate', 'same-origin')
    expect((await renderPage()).reason).toBe('not-embedded')
    fetchMetadata('iframe', 'navigate', 'same-origin')
    expect((await renderPage()).renderToken).toBe('<render-token>')
  })
})

describe('widget with no allowed domains configured', () => {
  beforeEach(() => {
    h.getOrgByWidgetToken.mockResolvedValue(orgWith(null))
  })

  it('is refused as not configured on another site, as before, whatever the fetch metadata', async () => {
    for (const dest of ['iframe', 'document', null]) {
      fetchMetadata(dest, dest ? 'navigate' : null, dest ? 'cross-site' : null)
      const props = await renderPage()
      expect(props.reason).toBe('not-configured')
    }
    expect(h.mintRenderToken).not.toHaveBeenCalled()
  })

  it('still opens on this instance\'s own host for a widget that may open there', async () => {
    h.headers.set('referer', `https://${SELF}/settings`)
    h.mayOpenOnOwnHost.mockResolvedValue(true)
    fetchMetadata('document', 'navigate', 'same-origin')
    expect((await renderPage()).renderToken).toBe('<render-token>')
    fetchMetadata(null, null, null)
    expect((await renderPage()).renderToken).toBe('<render-token>')
  })
})
