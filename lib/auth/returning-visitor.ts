// Marks a browser that has been signed in here before, so /login can greet a
// returning person with a plain sign-in screen instead of the free-trial pitch.
//
// The session cookie can't answer that question: once it expires, or the idle
// timeout ends the session, the browser holds nothing that says "this person
// already has an account". This cookie outlives the session on purpose. It
// carries no identity, only when a sign-in was seen, and it only changes which
// copy /login shows; it grants nothing.
//
// The value is `<issued-at seconds>.<signature>`, signed with AUTH_SECRET.
// /login honors only a value whose signature verifies and whose age is within
// the cookie lifetime; anything else is treated as a first visit.
//
// Set by the proxy (auth.ts `authorized`) on any signed-in page view that
// lacks a valid one, which also covers everyone who was already signed in
// before this existed. Signing out leaves it in place: a person who signs out
// is still a returning person.
//
// Web Crypto only, so this runs the same in the proxy and in the page.

export const RETURNING_VISITOR_COOKIE = 'al_returning'

// 400 days is the longest lifetime current browsers honor for any cookie.
export const RETURNING_VISITOR_MAX_AGE = 60 * 60 * 24 * 400

// Separates this signature from anything else derived from the same secret.
const SIGNING_LABEL = 'answerloops:returning-visitor:v1'

// Allowance for clock differences between server instances.
const CLOCK_SKEW_SECONDS = 300

interface CookieOptions {
  httpOnly: true
  sameSite: 'lax'
  path: '/'
  secure: boolean
  maxAge: number
  domain?: string
}

/**
 * Options for the marker cookie. Shares the session cookie's domain when the
 * deployment splits the marketing site and app across subdomains, so the
 * marker set while using the app is visible to /login on either host.
 */
export function returningVisitorCookieOptions(
  cookieDomain: string | undefined,
  secure: boolean
): CookieOptions {
  return {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    secure,
    maxAge: RETURNING_VISITOR_MAX_AGE,
    ...(cookieDomain ? { domain: cookieDomain } : {}),
  }
}

const encoder = new TextEncoder()

function hmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify']
  )
}

function message(issuedAt: number): Uint8Array<ArrayBuffer> {
  return encoder.encode(`${SIGNING_LABEL}:${issuedAt}`)
}

function toBase64Url(bytes: ArrayBuffer): string {
  let binary = ''
  for (const byte of new Uint8Array(bytes)) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function fromBase64Url(value: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) return null
  try {
    const padded = value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (value.length % 4)) % 4)
    const binary = atob(padded)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
    return bytes
  } catch {
    return null
  }
}

/**
 * A fresh signed marker value, or null when no secret is configured (the
 * marker is then simply never set, and /login shows the trial page).
 */
export async function signReturningVisitor(
  secret: string | undefined,
  nowSeconds: number = Math.floor(Date.now() / 1000)
): Promise<string | null> {
  if (!secret) return null
  const signature = await crypto.subtle.sign('HMAC', await hmacKey(secret), message(nowSeconds))
  return `${nowSeconds}.${toBase64Url(signature)}`
}

/**
 * True only for a value this deployment signed, issued within the cookie
 * lifetime. Malformed, unsigned, re-signed or expired values return false.
 */
export async function verifyReturningVisitor(
  value: string | undefined,
  secret: string | undefined,
  nowSeconds: number = Math.floor(Date.now() / 1000)
): Promise<boolean> {
  if (!value || !secret) return false
  const match = /^(\d{1,12})\.([A-Za-z0-9_-]{43})$/.exec(value)
  if (!match) return false

  const issuedAt = Number(match[1])
  if (issuedAt > nowSeconds + CLOCK_SKEW_SECONDS) return false
  if (nowSeconds - issuedAt > RETURNING_VISITOR_MAX_AGE) return false

  const signature = fromBase64Url(match[2])
  if (!signature) return false
  return crypto.subtle.verify('HMAC', await hmacKey(secret), signature, message(issuedAt))
}
