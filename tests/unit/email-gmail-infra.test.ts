import { describe, it, expect } from 'vitest'
import fs from 'fs'
import path from 'path'

// Structural/infra assertions for Phase 2 of the email integration redesign:
// Gmail OAuth send-only connection. See lib/db/schema.ts's
// emailOauthConnections table doc comment.

const ROOT = process.cwd()

function readSrc(relPath: string): string {
  const absPath = path.join(ROOT, relPath)
  expect(fs.existsSync(absPath), `File not found: ${relPath}`).toBe(true)
  return fs.readFileSync(absPath, 'utf-8')
}

// Load these once while the file is collected. Cold-loading them can take
// several seconds on a busy machine, and inside the first test that load
// counts against the test's 5s timeout. Later imports in this file reuse the
// packages loaded here.
await import('../../lib/db/schema')
await import('../../lib/email/gmail')
await import('../../lib/db/queries/email-oauth')

describe('schema: emailOauthConnections', () => {
  it('defines the emailOauthConnections table with the token/status columns', async () => {
    const { emailOauthConnections } = await import('../../lib/db/schema')
    const cols = emailOauthConnections as unknown as Record<string, unknown>
    for (const col of [
      'orgId',
      'provider',
      'mailboxAddress',
      'accessToken',
      'accessTokenExpiresAt',
      'refreshToken',
      'grantedScope',
      'status',
      'disconnectedAt',
    ]) {
      expect(cols, col).toHaveProperty(col)
    }
  })

  it('migration file creates email_oauth_connections with a required refresh_token', () => {
    const sql = readSrc('drizzle/0032_email_gmail_oauth.sql')
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS email_oauth_connections/)
    expect(sql).toMatch(/refresh_token TEXT NOT NULL/)
    expect(sql).toMatch(/org_id INTEGER NOT NULL UNIQUE REFERENCES orgs\(id\)/)
  })
})

describe('gmail OAuth + send wrapper (lib/email/gmail.ts)', () => {
  it('exports buildGmailAuthUrl, exchangeGmailCode, getValidGmailAccessToken, sendGmail, revokeGmailToken', async () => {
    const mod = await import('../../lib/email/gmail')
    expect(typeof mod.buildGmailAuthUrl).toBe('function')
    expect(typeof mod.exchangeGmailCode).toBe('function')
    expect(typeof mod.getValidGmailAccessToken).toBe('function')
    expect(typeof mod.sendGmail).toBe('function')
    expect(typeof mod.revokeGmailToken).toBe('function')
  })

  it('requests only the gmail.send scope, not full mailbox read access', () => {
    const src = readSrc('lib/email/gmail.ts')
    expect(src).toContain('https://www.googleapis.com/auth/gmail.send')
    expect(src).not.toContain('gmail.readonly')
    expect(src).not.toContain('gmail.modify')
  })
})

describe('email-oauth query layer', () => {
  it('exports the CRUD + status functions', async () => {
    const q = await import('../../lib/db/queries/email-oauth')
    for (const fn of [
      'getEmailOauthConnection',
      'upsertEmailOauthConnection',
      'updateOauthAccessToken',
      'markEmailOauthDisconnected',
      'deleteEmailOauthConnection',
    ]) {
      expect(typeof (q as Record<string, unknown>)[fn], fn).toBe('function')
    }
  })

  it('encrypts access_token and refresh_token through lib/crypto/tokens on write', () => {
    const src = readSrc('lib/db/queries/email-oauth.ts')
    expect(src).toContain('encryptToken(input.accessToken)')
    expect(src).toContain('encryptToken(input.refreshToken)')
  })
})

describe('send path: lib/email/reply.ts branches on email_send_method === oauth', () => {
  it('tries Gmail first, never returns early before RESEND_API_KEY is even checked', () => {
    const src = readSrc('lib/email/reply.ts')
    const oauthIdx = src.indexOf("integration?.email_send_method === 'oauth'")
    const apiKeyIdx = src.indexOf('const apiKey = process.env.RESEND_API_KEY')
    expect(oauthIdx).toBeGreaterThan(-1)
    expect(apiKeyIdx).toBeGreaterThan(-1)
    expect(oauthIdx).toBeLessThan(apiKeyIdx)
  })

  it('flips the connection to disconnected and notifies admins only when the grant is gone', () => {
    const src = readSrc('lib/email/reply.ts')
    const helper = src.slice(src.indexOf('async function handleTokenFailure'), src.indexOf('async function sendViaGmail'))
    expect(helper).toContain("if (failure.error === 'reauth_required')")
    expect(helper).toContain('markEmailOauthDisconnected(orgId)')
    expect(helper).toContain('notifyAdminsOauthDisconnected(orgId, provider)')
    expect(src).toContain("handleTokenFailure(token, orgId, 'gmail')")
  })

  it('falls back to the Resend path unless the mailbox may already have sent the reply', () => {
    const src = readSrc('lib/email/reply.ts')
    const oauthBlockStart = src.indexOf("integration?.email_send_method === 'oauth'")
    const oauthBlockEnd = src.indexOf('const apiKey = process.env.RESEND_API_KEY')
    const oauthBlock = src.slice(oauthBlockStart, oauthBlockEnd)
    // The only early return of UNKNOWN is the 'stop' case; 'fallback' falls through.
    expect(oauthBlock.match(/return UNKNOWN/g)).toHaveLength(1)
    expect(oauthBlock.indexOf("if (sent === 'stop')")).toBeLessThan(oauthBlock.indexOf('return UNKNOWN'))
    expect(oauthBlock).toContain("if (sent !== 'fallback') return sentAs(sent.rfcMessageId)")
  })
})

describe('server actions + routes: Gmail connect/disconnect flow', () => {
  it('exports disconnectOauthAction (shared with Outlook — see email-outlook-infra.test.ts), revoking Gmail best-effort before deleting the row', () => {
    const src = readSrc('lib/actions/integrations.ts')
    expect(src).toContain('export async function disconnectOauthAction')
    const fnStart = src.indexOf('export async function disconnectOauthAction')
    const fnBody = src.slice(fnStart, fnStart + 1200)
    expect(fnBody).toContain('revokeGmailToken(existing.refresh_token)')
    expect(fnBody).toContain("'platform'")
  })

  it('install route redirects to the Gmail consent screen with signed state and a nonce cookie', () => {
    const src = readSrc('app/api/email/gmail/install/route.ts')
    expect(src).toContain('buildGmailAuthUrl')
    expect(src).toContain("createOAuthState({ provider: 'gmail'")
    expect(src).toContain("setOAuthNonceCookie(NextResponse.redirect(authUrl), 'gmail', nonce)")
    expect(src).toContain("requireOrgAccess(['owner', 'admin'])")
    expect(src).not.toContain('base64url')
  })

  it('callback route verifies the signed state against the caller and upserts the connection + send method', () => {
    const src = readSrc('app/api/email/gmail/callback/route.ts')
    expect(src).toContain("provider: 'gmail'")
    expect(src).toContain('verifyOAuthCallback(')
    expect(src).toContain('cookieNonce')
    expect(src).toContain('upsertEmailOauthConnection')
    expect(src).toContain("emailSendMethod: 'oauth'")
  })
})

describe('API route: app/api/email-oauth/route.ts', () => {
  it('requires auth (via requireOrgAccess) and never returns access_token/refresh_token to the client', () => {
    const src = readSrc('app/api/email-oauth/route.ts')
    expect(src).toContain('await requireOrgAccess()')
    expect(src).toContain('_at, refresh_token: _rt')
  })
})
