// A visitor's answer to the analytics banner. Accepting allows analytics
// cookies; anything else keeps the cookieless counting.
// Remembered in a first-party cookie so it holds on the website and the app
// subdomain.

import { browserDeclines, hasOptedOut, sharedCookie } from '@/lib/analytics/opt-out'

export const CONSENT_COOKIE = 'al_analytics_consent'
export const CONSENT_CHANGE = 'answerloops:consent'
const SIX_MONTHS_SECONDS = 60 * 60 * 24 * 180

export type Consent = 'granted' | 'denied'

export function readConsent(cookies: string): Consent | null {
  for (const part of cookies.split(';')) {
    const [name, value] = part.trim().split('=')
    if (name === CONSENT_COOKIE && (value === 'granted' || value === 'denied')) return value
  }
  return null
}

export function consentCookie(consent: Consent, hostname: string, secure: boolean): string {
  return sharedCookie(CONSENT_COOKIE, consent, SIX_MONTHS_SECONDS, hostname, secure)
}

export function saveConsent(consent: Consent): void {
  document.cookie = consentCookie(consent, window.location.hostname, window.location.protocol === 'https:')
  window.dispatchEvent(new Event(CONSENT_CHANGE))
}

/** True only when the visitor accepted and nothing since has said otherwise. */
export function cookiesAllowed(cookies: string, nav: Parameters<typeof browserDeclines>[0]): boolean {
  return readConsent(cookies) === 'granted' && !hasOptedOut(cookies) && !browserDeclines(nav)
}

export function subscribeConsent(listener: () => void): () => void {
  window.addEventListener(CONSENT_CHANGE, listener)
  return () => window.removeEventListener(CONSENT_CHANGE, listener)
}
