// @vitest-environment happy-dom
import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import { CONSENT_COOKIE, consentCookie, cookiesAllowed, readConsent, saveConsent } from '@/lib/analytics/consent'
import { ConsentBanner } from '@/components/analytics/consent-banner'
import { ConsentChoice } from '@/components/marketing/consent-choice'
import { filterAnalyticsEvent } from '@/lib/analytics/web'

const path = vi.hoisted(() => ({ value: '/pricing' }))
vi.mock('next/navigation', () => ({ usePathname: () => path.value }))

vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 204 })))

const clear = () => {
  for (const name of [CONSENT_COOKIE, 'al_consent_id', 'al_analytics_off']) document.cookie = `${name}=; Max-Age=0; Path=/`
}

afterEach(() => {
  cleanup()
  clear()
  path.value = '/pricing'
})

describe('analytics consent', () => {
  it('reads only the two known answers', () => {
    expect(readConsent(`a=1; ${CONSENT_COOKIE}=granted`)).toBe('granted')
    expect(readConsent(`${CONSENT_COOKIE}=denied`)).toBe('denied')
    expect(readConsent(`${CONSENT_COOKIE}=yes`)).toBeNull()
    expect(readConsent('')).toBeNull()
  })

  it('shares the answer with the app subdomain for six months', () => {
    const cookie = consentCookie('granted', 'app.answerloops.com', true)
    expect(cookie).toContain('Domain=answerloops.com')
    expect(cookie).toContain('Max-Age=15552000')
    expect(cookie).toContain('Secure')
  })

  it('allows cookies only after acceptance, with no later refusal', () => {
    const yes = `${CONSENT_COOKIE}=granted`
    expect(cookiesAllowed(yes, {})).toBe(true)
    expect(cookiesAllowed('', {})).toBe(false)
    expect(cookiesAllowed(`${yes}; al_analytics_off=1`, {})).toBe(false)
    expect(cookiesAllowed(yes, { globalPrivacyControl: true })).toBe(false)
  })

  it.each([
    ['Accept all', 'granted'],
    ['Decline', 'denied'],
  ])('%s remembers the answer and closes the banner', (name, answer) => {
    render(<ConsentBanner privacyUrl="/privacy" />)
    fireEvent.click(screen.getByRole('button', { name }))
    expect(readConsent(document.cookie)).toBe(answer)
    expect(screen.queryByRole('button', { name })).toBeNull()
  })

  it('does not ask on private pages', () => {
    path.value = '/dashboard'
    render(<ConsentBanner privacyUrl="/privacy" />)
    expect(screen.queryByRole('button', { name: 'Accept all' })).toBeNull()
  })

  it('does not ask someone who switched analytics off', () => {
    document.cookie = 'al_analytics_off=1; Path=/'
    render(<ConsentBanner privacyUrl="/privacy" />)
    expect(screen.queryByRole('button', { name: 'Accept all' })).toBeNull()
  })

  it('lets the answer be changed on the privacy page', () => {
    render(<ConsentChoice />)
    fireEvent.click(screen.getByRole('button', { name: 'Accept' }))
    expect(readConsent(document.cookie)).toBe('granted')
    fireEvent.click(screen.getByRole('button', { name: 'Withdraw' }))
    expect(readConsent(document.cookie)).toBe('denied')
  })

  it('records each answer, with an ID only for someone who accepted', () => {
    const send = vi.fn(async () => new Response(null, { status: 204 }))
    vi.stubGlobal('fetch', send)
    const sent = () => send.mock.calls.map((call) => JSON.parse((call as unknown as [string, RequestInit])[1].body as string))

    saveConsent('denied')
    saveConsent('granted')
    saveConsent('denied')

    const [declined, accepted, withdrawn] = sent()
    expect(declined).toMatchObject({ choice: 'declined', consentId: null })
    expect(accepted.choice).toBe('accepted')
    expect(accepted.consentId).toBeTruthy()
    expect(withdrawn).toMatchObject({ choice: 'withdrawn', consentId: accepted.consentId })
    vi.unstubAllGlobals()
  })

  it('counts a finished sign-up without naming the private page', () => {
    const origin = 'https://app.answerloops.com'
    const out = filterAnalyticsEvent(
      { event: 'signed_up', properties: { $pathname: '/onboarding', $current_url: `${origin}/onboarding?x=1` } as Record<string, unknown> },
      origin,
    )
    expect(out?.properties).toEqual({ $pathname: '/', $current_url: `${origin}/` })
  })
})
