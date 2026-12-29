// A visitor's answer to the analytics banner. Accepting allows analytics
// cookies; anything else keeps the cookieless counting.
// Remembered in a first-party cookie so it holds on the website and the app
// subdomain.

import { browserDeclines, hasOptedOut, sharedCookie } from '@/lib/analytics/opt-out'

export const CONSENT_COOKIE = 'al_analytics_consent'
export const CONSENT_CHANGE = 'answerloops:consent'
const SIX_MONTHS_SECONDS = 60 * 60 * 24 * 180

export type Consent = 'granted' | 'denied'

/** Change this whenever the banner's wording changes, so each record says what was shown. */
export const NOTICE_VERSION = '2026-12-27'
export const CONSENT_ID_COOKIE = 'al_consent_id'
export const CONSENT_CHOICES = ['accepted', 'declined', 'withdrawn'] as const
export type ConsentChoiceRecord = (typeof CONSENT_CHOICES)[number]
export type ConsentRecord = { choice: ConsentChoiceRecord; consentId: string | null; noticeVersion: string }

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

function readConsentId(cookies: string): string | null {
  const match = cookies.split(';').map((c) => c.trim()).find((c) => c.startsWith(`${CONSENT_ID_COOKIE}=`))
  return match?.slice(CONSENT_ID_COOKIE.length + 1) || null
}

/**
 * Sends an answer to the consent log. Only someone who accepted gets an ID, so
 * that accepting and later withdrawing can be matched up.
 */
export function logConsent(choice: ConsentChoiceRecord): void {
  let consentId = readConsentId(document.cookie)
  if (choice === 'accepted') {
    consentId ??= crypto.randomUUID()
    document.cookie = sharedCookie(
      CONSENT_ID_COOKIE, consentId, SIX_MONTHS_SECONDS, window.location.hostname, window.location.protocol === 'https:',
    )
  }
  const record: ConsentRecord = { choice, consentId, noticeVersion: NOTICE_VERSION }
  // A failed write must not get in the way of the visitor's choice.
  fetch('/api/consent', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(record),
    keepalive: true,
  }).catch(() => {})
}

export function saveConsent(consent: Consent): void {
  const withdrawing = consent === 'denied' && readConsent(document.cookie) === 'granted'
  document.cookie = consentCookie(consent, window.location.hostname, window.location.protocol === 'https:')
  logConsent(consent === 'granted' ? 'accepted' : withdrawing ? 'withdrawn' : 'declined')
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
