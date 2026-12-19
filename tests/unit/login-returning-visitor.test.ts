import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import {
  RETURNING_VISITOR_MAX_AGE,
  returningVisitorCookieOptions,
  signReturningVisitor,
  verifyReturningVisitor,
} from '@/lib/auth/returning-visitor'

const page = readFileSync(path.join(process.cwd(), 'app/login/page.tsx'), 'utf-8')
const auth = readFileSync(path.join(process.cwd(), 'auth.ts'), 'utf-8')

const SECRET = '<test-signing-secret-of-sufficient-length>'
const OTHER_SECRET = '<a-different-signing-secret-of-enough-length>'
const NOW = 1_800_000_000

describe('returning-visitor marker cookie options', () => {
  it('outlives the session by the longest lifetime browsers honor', () => {
    expect(RETURNING_VISITOR_MAX_AGE).toBe(60 * 60 * 24 * 400)
  })

  it('is httpOnly, lax and site-wide', () => {
    const opts = returningVisitorCookieOptions(undefined, true)
    expect(opts).toMatchObject({ httpOnly: true, sameSite: 'lax', path: '/', secure: true })
    expect(opts).not.toHaveProperty('domain')
  })

  it('shares the session cookie domain on a split-subdomain deployment', () => {
    expect(returningVisitorCookieOptions('.example.com', true).domain).toBe('.example.com')
  })
})

describe('signing and verifying the marker', () => {
  it('accepts a value it signed', async () => {
    const value = await signReturningVisitor(SECRET, NOW)
    expect(value).toMatch(/^\d+\.[A-Za-z0-9_-]{43}$/)
    expect(await verifyReturningVisitor(value!, SECRET, NOW)).toBe(true)
  })

  it('accepts a value until the end of the cookie lifetime, then not', async () => {
    const value = await signReturningVisitor(SECRET, NOW)
    expect(await verifyReturningVisitor(value!, SECRET, NOW + RETURNING_VISITOR_MAX_AGE)).toBe(true)
    expect(await verifyReturningVisitor(value!, SECRET, NOW + RETURNING_VISITOR_MAX_AGE + 1)).toBe(false)
  })

  it('rejects a value dated in the future beyond clock skew', async () => {
    const value = await signReturningVisitor(SECRET, NOW + 3600)
    expect(await verifyReturningVisitor(value!, SECRET, NOW)).toBe(false)
  })

  it('rejects a value signed with a different secret', async () => {
    const value = await signReturningVisitor(OTHER_SECRET, NOW)
    expect(await verifyReturningVisitor(value!, SECRET, NOW)).toBe(false)
  })

  it('rejects a hand-written value', async () => {
    for (const value of ['1', 'true', '', `${NOW}`, `${NOW}.`, `${NOW}.${'A'.repeat(43)}`]) {
      expect(await verifyReturningVisitor(value, SECRET, NOW), value).toBe(false)
    }
  })

  it('rejects a signed value whose timestamp was changed', async () => {
    const value = await signReturningVisitor(SECRET, NOW)
    const [, signature] = value!.split('.')
    expect(await verifyReturningVisitor(`${NOW - 10}.${signature}`, SECRET, NOW)).toBe(false)
  })

  it('rejects a signed value whose signature was changed', async () => {
    const value = await signReturningVisitor(SECRET, NOW)
    const last = value!.at(-1) === 'A' ? 'B' : 'A'
    expect(await verifyReturningVisitor(value!.slice(0, -1) + last, SECRET, NOW)).toBe(false)
  })

  it('does nothing without a secret', async () => {
    expect(await signReturningVisitor(undefined, NOW)).toBeNull()
    const value = await signReturningVisitor(SECRET, NOW)
    expect(await verifyReturningVisitor(value!, undefined, NOW)).toBe(false)
  })
})

describe('the proxy stamps the marker', () => {
  it('verifies before re-signing, and skips API calls and anonymous requests', () => {
    expect(auth).toContain("if (!session?.user || pendingSignup || pathname.startsWith('/api/')) return true")
    expect(auth).toContain('await verifyReturningVisitor(current, secret)')
    expect(auth).toContain('await signReturningVisitor(secret)')
    expect(auth).toContain('if (isPublic(pathname)) return allow()')
    expect(auth).toMatch(/return allow\(\)\s*\},\s*async jwt/)
  })
})

describe('the login page', () => {
  it('shows the plain sign-in screen only for a verified marker', () => {
    expect(page).toContain('verifyReturningVisitor(')
    expect(page).toContain('<ReturningSignIn')
    expect(page).toContain('Welcome back')
  })

  it('still shows the trial pitch on request or for a promotion link', () => {
    expect(page).toContain("wantsTrial !== '1'")
    expect(page).toContain('!promoCode')
    expect(page).toContain('Start a free trial')
  })
})
