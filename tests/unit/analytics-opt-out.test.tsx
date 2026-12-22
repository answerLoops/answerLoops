// @vitest-environment happy-dom
import { describe, it, expect, afterEach } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { browserDeclines, hasOptedOut, optOutCookie } from '@/lib/analytics/opt-out'
import { AnalyticsToggle } from '@/components/marketing/analytics-toggle'

describe('analytics opt-out', () => {
  afterEach(() => {
    cleanup()
    document.cookie = optOutCookie(false, window.location.hostname, false)
  })

  it('reads the choice from among other cookies', () => {
    expect(hasOptedOut('a=1; al_analytics_off=1')).toBe(true)
    expect(hasOptedOut('a=1; al_analytics_off=')).toBe(false)
    expect(hasOptedOut('')).toBe(false)
  })

  it('shares the cookie between the website and the app subdomain', () => {
    expect(optOutCookie(true, 'app.answerloops.com', true)).toContain('Domain=answerloops.com')
    expect(optOutCookie(true, 'answerloops.com', true)).toContain('Domain=answerloops.com')
    expect(optOutCookie(true, 'localhost', false)).not.toContain('Domain=')
    expect(optOutCookie(true, '127.0.0.1', false)).not.toContain('Domain=')
  })

  it('expires the cookie when analytics is switched back on', () => {
    expect(optOutCookie(false, 'answerloops.com', true)).toContain('Max-Age=0')
  })

  it('honours browser signals', () => {
    expect(browserDeclines({ globalPrivacyControl: true })).toBe(true)
    expect(browserDeclines({ doNotTrack: '1' })).toBe(true)
    expect(browserDeclines({})).toBe(false)
  })

  it('switches off and on again', async () => {
    render(<AnalyticsToggle />)
    const toggle = await screen.findByRole('switch', { name: 'Website analytics' })
    expect(toggle.getAttribute('aria-checked')).toBe('true')
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    expect(hasOptedOut(document.cookie)).toBe(true)
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-checked')).toBe('true')
    expect(hasOptedOut(document.cookie)).toBe(false)
  })
})
