import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { verifyRenderToken, verifyTestRenderToken } from '@/lib/widget/render-token'

/**
 * Test mode on the widget panel page (?test=1): only a signed-in member of the
 * widget's workspace gets it, and gets a test render token with lead capture
 * and answer flags off. Anyone else is refused, never served a visitor chat.
 * isSignedInMember (lib/widget/own-host-embed.ts) is the real one; only the
 * session and the membership lookup under it are mocked.
 */

const h = vi.hoisted(() => ({
  getOrgByWidgetToken: vi.fn(),
  orgHasFeature: vi.fn(),
  rateLimitShared: vi.fn(),
  auth: vi.fn(),
  isOrgMember: vi.fn(),
  headers: new Map<string, string>(),
}))

vi.mock('next/headers', () => ({ headers: async () => ({ get: (k: string) => h.headers.get(k.toLowerCase()) ?? null }) }))
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND')
  },
}))
vi.mock('@/auth', () => ({ auth: h.auth }))
vi.mock('@/lib/auth/membership', () => ({ isOrgMember: h.isOrgMember }))
vi.mock('@/lib/db/queries/widgets', () => ({ getOrgByWidgetToken: h.getOrgByWidgetToken }))
vi.mock('@/lib/billing/entitlements-server', () => ({ orgHasFeature: h.orgHasFeature }))
vi.mock('@/lib/db/queries/widget-logos', () => ({ getWidgetLogoVersion: vi.fn(async () => null) }))
vi.mock('@/lib/ratelimit', () => ({ rateLimitShared: h.rateLimitShared }))
vi.mock('@/lib/http/client-ip', () => ({ clientIp: () => '203.0.113.9' }))
vi.mock('@/app/widget/[widgetToken]/widget-chat', () => ({ WidgetChat: () => null }))
vi.mock('@/app/widget/[widgetToken]/embed-refused', () => ({ EmbedRefused: () => null }))

const TOKEN = 'a1'.repeat(24)
const IP = '203.0.113.9'

const org = {
  id: 7,
  name: 'Acme',
  widget_token: TOKEN,
  widget_slug: null,
  widget_allowed_origins: 'acme.test',
  widget_lead_capture_mode: 'on-failure',
  widget_appearance: { title: null, welcome: null, brandColor: null, starterQuestions: [], starterEnabled: true },
}

const { default: WidgetPage } = await import('@/app/widget/[widgetToken]/page')
const { WidgetChat } = await import('@/app/widget/[widgetToken]/widget-chat')
const { EmbedRefused } = await import('@/app/widget/[widgetToken]/embed-refused')
const { isSignedInMember } = await import('@/lib/widget/own-host-embed')

type Element = { type: unknown; props: Record<string, unknown> }

const render = async (test?: string) =>
  (await WidgetPage({
    params: Promise.resolve({ widgetToken: TOKEN }),
    searchParams: Promise.resolve(test === undefined ? {} : { test }),
  })) as unknown as Element

const signIn = (member: boolean) => {
  h.auth.mockResolvedValue({ user: { id: 'user-1' } })
  h.isOrgMember.mockResolvedValue(member)
}

function expectRefusal(element: Element) {
  expect(element.type).toBe('div')
  expect(JSON.stringify(element)).toContain('Sign in to this workspace again to test the chat.')
  expect(element.props).not.toHaveProperty('renderToken')
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv('AUTH_SECRET', '<test-auth-secret>')
  vi.stubEnv('DEPLOYMENT_MODE', 'cloud')
  vi.stubEnv('SITE_CHAT_WIDGET_ID', '')
  h.headers.clear()
  // The test panel: a frame on the AI Chat page, so on the instance's own host.
  h.headers.set('referer', 'https://app.test/settings')
  h.headers.set('host', 'app.test')
  h.headers.set('sec-fetch-dest', 'iframe')
  h.rateLimitShared.mockResolvedValue({ ok: true })
  h.orgHasFeature.mockResolvedValue(true)
  h.getOrgByWidgetToken.mockResolvedValue(org)
  h.auth.mockResolvedValue(null)
  h.isOrgMember.mockResolvedValue(false)
})

afterEach(() => vi.unstubAllEnvs())

describe('widget page in test mode, for a member', () => {
  it('mints a token that only counts as a test token', async () => {
    signIn(true)
    const element = await render('1')
    expect(element.type).toBe(WidgetChat)
    const token = element.props.renderToken
    expect(verifyTestRenderToken(token, TOKEN, IP)).toBe(true)
    expect(verifyRenderToken(token, TOKEN, IP)).toBe(false)
    expect(h.isOrgMember).toHaveBeenCalledWith('user-1', 7)
  })

  it('turns off lead capture and answer flags, without checking the flag plan', async () => {
    signIn(true)
    const { props } = await render('1')
    expect(props.testMode).toBe(true)
    expect(props.isSelfPreview).toBe(true)
    expect(props.leadCaptureMode).toBe('off')
    expect(props.answerFlagsEnabled).toBe(false)
    expect(h.orgHasFeature).not.toHaveBeenCalledWith(7, 'kb_review_queue')
  })
})

describe('widget page in test mode, for anyone else', () => {
  // A listed customer site, so the embed check passes and only membership is left.
  beforeEach(() => h.headers.set('referer', 'https://acme.test/help'))

  it('refuses a visitor who is not signed in', async () => {
    expectRefusal(await render('1'))
  })

  it('refuses a signed-in user of another workspace', async () => {
    signIn(false)
    expectRefusal(await render('1'))
  })

  it('refuses a non-member on a self-hosted instance too', async () => {
    vi.stubEnv('DEPLOYMENT_MODE', 'self-hosted')
    h.headers.set('referer', 'https://app.test/settings')
    expectRefusal(await render('1'))
  })

  it('asks an expired sign-in to sign in again, rather than naming the domain list', async () => {
    h.headers.set('referer', 'https://app.test/settings')
    expectRefusal(await render('1'))
  })

  it('does not let membership get past the allowed domains', async () => {
    signIn(true)
    h.headers.set('referer', 'https://unlisted.test/')
    expect((await render('1')).type).toBe(EmbedRefused)
  })
})

describe('widget page without test mode', () => {
  it.each([undefined, '0', 'true'])('serves a visitor chat for test=%s, even to a member', async (value) => {
    signIn(true)
    h.headers.set('referer', 'https://acme.test/help')
    const { props } = await render(value)
    expect(verifyRenderToken(props.renderToken, TOKEN, IP)).toBe(true)
    expect(verifyTestRenderToken(props.renderToken, TOKEN, IP)).toBe(false)
    expect(props.testMode).toBe(false)
    expect(props.leadCaptureMode).toBe('on-failure')
    expect(props.answerFlagsEnabled).toBe(true)
    expect(h.auth).not.toHaveBeenCalled()
  })
})

describe('isSignedInMember', () => {
  it('has no self-hosted or own-site-widget shortcut', async () => {
    vi.stubEnv('DEPLOYMENT_MODE', 'self-hosted')
    vi.stubEnv('SITE_CHAT_WIDGET_ID', TOKEN)
    expect(await isSignedInMember(7)).toBe(false)
  })

  it('is false for a session with no user id, without a membership lookup', async () => {
    h.auth.mockResolvedValue({ user: {} })
    expect(await isSignedInMember(7)).toBe(false)
    expect(h.isOrgMember).not.toHaveBeenCalled()
  })

  it('asks about the workspace it was given', async () => {
    signIn(true)
    expect(await isSignedInMember(12)).toBe(true)
    expect(h.isOrgMember).toHaveBeenCalledWith('user-1', 12)
  })
})
