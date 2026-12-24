import { describe, it, expect } from 'vitest'
import fs from 'fs'
import path from 'path'

// The blog newsletter signup endpoint is public, unauthenticated, and writes
// a caller-supplied email address straight into a new table — the same abuse
// class as any public pre-auth endpoint that sends an outbound email per call
// (see app/api/widget/lead/route.ts), so it carries the same controls: a
// per-IP rate limit via lib/ratelimit's rateLimitShared, a capped body read
// via readBodyCapped, and a length-bounded, shape-checked address.
//
// Next.js route modules cannot be imported in vitest (same constraint noted
// in tests/unit/circle-webhook-route.test.ts and
// tests/unit/discourse-webhook-route.test.ts), so the route behavior is
// locked in via source-file structural assertions rather than an invoked
// handler with a mocked DB client.

const ROOT = process.cwd()

function read(relPath: string): string {
  const absPath = path.join(ROOT, relPath)
  expect(fs.existsSync(absPath), `File not found: ${relPath}`).toBe(true)
  return fs.readFileSync(absPath, 'utf-8')
}

describe('drizzle/0044_newsletter_subscribers.sql', () => {
  const file = path.join(ROOT, 'drizzle/0044_newsletter_subscribers.sql')

  it('exists and is non-empty', () => {
    expect(fs.existsSync(file)).toBe(true)
    expect(fs.readFileSync(file, 'utf-8').trim().length).toBeGreaterThan(0)
  })

  it('creates the newsletter_subscribers table', () => {
    const sql = fs.readFileSync(file, 'utf-8')
    expect(sql).toMatch(/CREATE TABLE(\s+IF NOT EXISTS)?\s+newsletter_subscribers/i)
  })

  it('defines email as UNIQUE and NOT NULL', () => {
    const sql = fs.readFileSync(file, 'utf-8')
    // Match the email column line specifically, not just any UNIQUE/NOT NULL
    // elsewhere in the file.
    const emailLine = sql.split('\n').find((l) => /^\s*email\s/i.test(l))
    expect(emailLine, 'no email column line found').toBeDefined()
    expect(emailLine).toMatch(/NOT NULL/i)
    expect(emailLine).toMatch(/UNIQUE/i)
  })
})

describe('drizzle/0045_newsletter_unsubscribe.sql', () => {
  const file = path.join(ROOT, 'drizzle/0045_newsletter_unsubscribe.sql')

  it('exists and adds the unsubscribe token + unsubscribed_at columns', () => {
    expect(fs.existsSync(file)).toBe(true)
    const sql = fs.readFileSync(file, 'utf-8')
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS unsubscribe_token/i)
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS unsubscribed_at/i)
  })
})

describe('lib/db/schema.ts: newsletterSubscribers', () => {
  it('exports a newsletterSubscribers table', async () => {
    const schema = await import('../../lib/db/schema')
    expect(schema).toHaveProperty('newsletterSubscribers')
  })

  it('maps to the newsletter_subscribers table with an email column', () => {
    const schemaSrc = read('lib/db/schema.ts')
    const tableIdx = schemaSrc.indexOf("pgTable(\n  'newsletter_subscribers'")
    expect(tableIdx).toBeGreaterThan(-1)
  })

  it('carries an unsubscribe token distinct from the email column', () => {
    const schemaSrc = read('lib/db/schema.ts')
    expect(schemaSrc).toContain("unsubscribeToken: text('unsubscribe_token')")
    expect(schemaSrc).toContain("unsubscribedAt: text('unsubscribed_at')")
  })
})

describe('lib/db/queries/newsletter.ts', () => {
  it('exposes the lookup, confirm and unsubscribe-by-token helpers', async () => {
    const queries = await import('../../lib/db/queries/newsletter')
    expect(queries).toHaveProperty('getSubscriberByEmail')
    expect(queries).toHaveProperty('confirmSubscription')
    expect(queries).toHaveProperty('unsubscribeByToken')
  })
})

describe('newsletter route carries the standard public-endpoint abuse controls', () => {
  it('uses the shared limiter and capped body reader instead of no controls', () => {
    const src = read('app/api/newsletter/route.ts')
    expect(src).toContain("import { rateLimitShared } from '@/lib/ratelimit'")
    expect(src).toContain("import { readBodyCapped } from '@/lib/http/read-body-capped'")
    expect(src).toContain("import { clientIp } from '@/lib/http/client-ip'")
  })

  it('rate-limits by IP before reading the body', () => {
    const src = read('app/api/newsletter/route.ts')
    const limitIdx = src.indexOf('rateLimitShared(`newsletter-ip:')
    const bodyIdx = src.indexOf('readBodyCapped(req')
    expect(limitIdx).toBeGreaterThan(-1)
    expect(bodyIdx).toBeGreaterThan(-1)
    expect(bodyIdx).toBeGreaterThan(limitIdx)
  })

  it('rejects with 429 when the limiter trips and 413 when the body is too large', () => {
    const src = read('app/api/newsletter/route.ts')
    expect(src).toContain('status: 429')
    expect(src).toContain('status: 413')
  })

  it('bounds the email address by length and shape instead of a bare @ check', () => {
    const src = read('app/api/newsletter/route.ts')
    expect(src).toContain('const MAX_EMAIL_CHARS = 254')
    const capIdx = src.indexOf('normalized.length > MAX_EMAIL_CHARS')
    const patternIdx = src.indexOf('EMAIL_PATTERN.test(normalized)')
    expect(capIdx).toBeGreaterThan(-1)
    expect(patternIdx).toBeGreaterThan(-1)
  })

  it('rejects requests that bypassed the edge proxy before trusting the client IP', () => {
    const src = read('app/api/newsletter/route.ts')
    const guardIdx = src.indexOf('verifyOriginProxy(req)')
    const ipIdx = src.indexOf('clientIp(req)')
    expect(guardIdx).toBeGreaterThan(-1)
    expect(guardIdx).toBeLessThan(ipIdx)
  })

  it('never subscribes from the POST: it only emails a confirmation link', () => {
    const src = read('app/api/newsletter/route.ts')
    expect(src).not.toContain('createSubscriber')
    expect(src).not.toContain('resubscribe')
    expect(src).toContain('sendNewsletterConfirmRequest(normalized)')
  })

  it('answers identically for new, subscribed, unsubscribed and throttled addresses', () => {
    const src = read('app/api/newsletter/route.ts')
    expect(src).not.toContain('already:')
    // Lookup, per-email limit and send all run after the response is built.
    const afterIdx = src.indexOf('after(async')
    expect(afterIdx).toBeGreaterThan(-1)
    expect(src.indexOf('getSubscriberByEmail(normalized)')).toBeGreaterThan(afterIdx)
    expect(src.indexOf('newsletter-email:')).toBeGreaterThan(afterIdx)
    expect(src.lastIndexOf('return NextResponse.json({ ok: true })')).toBeGreaterThan(afterIdx)
  })

  it('returns 400 for a non-string or malformed email', () => {
    const src = read('app/api/newsletter/route.ts')
    expect(src).toContain("status: 400")
    expect(src).toContain("typeof email !== 'string'")
  })
})

describe('auth.ts PUBLIC_PATHS includes /api/newsletter and /unsubscribe', () => {
  it('are both present in the PUBLIC_PATHS allowlist', () => {
    const authSrc = read('auth.ts')
    const match = authSrc.match(/const PUBLIC_PATHS = \[([\s\S]*?)\]/)
    expect(match, 'Could not find PUBLIC_PATHS in auth.ts').not.toBeNull()
    const publicPaths = match![1].split(',').map((s) => s.trim().replace(/^'|'$/g, '')).filter(Boolean)
    expect(publicPaths).toContain('/api/newsletter')
    expect(publicPaths).toContain('/unsubscribe')
  })
})

describe('lib/marketing/website-paths.ts WEBSITE_PATHS includes /unsubscribe', () => {
  it('is present so the unsubscribe page stays on the marketing host instead of 307ing to /login on the app subdomain', () => {
    const websitePathsSrc = read('lib/marketing/website-paths.ts')
    const match = websitePathsSrc.match(/export const WEBSITE_PATHS = \[([\s\S]*?)\] as const/)
    expect(match, 'Could not find WEBSITE_PATHS in lib/marketing/website-paths.ts').not.toBeNull()
    const websitePaths = match![1].split(',').map((s) => s.trim().replace(/^'|'$/g, '')).filter(Boolean)
    expect(websitePaths).toContain('/unsubscribe')
  })
})

describe('app/unsubscribe/page.tsx', () => {
  it('unsubscribes by token only from the form action (see unsubscribe-page.test.tsx for the page itself)', () => {
    const src = read('app/unsubscribe/page.tsx')
    expect(src).toContain("import { unsubscribeByToken } from '@/lib/db/queries/newsletter'")
    const action = src.slice(src.indexOf('async function unsubscribe('), src.indexOf('export default'))
    expect(action).toContain("'use server'")
    expect(action).toContain('unsubscribeByToken(token)')
    expect(src.match(/unsubscribeByToken\(/g)).toHaveLength(1)
  })
})

describe('lib/email/send.ts: sendNewsletterConfirmation', () => {
  it('is signed from Nathan and links to the unsubscribe page with the token', () => {
    const src = read('lib/email/send.ts')
    const fnIdx = src.indexOf('export async function sendNewsletterConfirmation')
    expect(fnIdx).toBeGreaterThan(-1)
    const fnSrc = src.slice(fnIdx, src.indexOf('\n}', fnIdx))
    expect(fnSrc).toContain('Nathan, Founder of answerLoops')
    expect(fnSrc).toContain('/unsubscribe?token=')
    expect(fnSrc).toContain('RESEND_NEWSLETTER_FROM')
  })

  it('is a no-op without a Resend API key, same as the other transactional emails', () => {
    const src = read('lib/email/send.ts')
    const fnIdx = src.indexOf('export async function sendNewsletterConfirmation')
    const fnSrc = src.slice(fnIdx, src.indexOf('\n}', fnIdx))
    // sendSystemEmail sends nothing without an API key or in mock mode; that
    // behaviour is tested directly in email-system-send.test.ts.
    expect(fnSrc).toContain('sendSystemEmail(')
    expect(fnSrc).toContain("variant: 'personal'")
  })
})
