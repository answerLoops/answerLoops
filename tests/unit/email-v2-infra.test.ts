import { describe, it, expect } from 'vitest'
import fs from 'fs'
import path from 'path'

// Structural/infra assertions for Email Channel v2: platform-hosted inbound
// address, RFC Message-ID threading, idempotency, and delivery-status
// tracking. Next.js route modules can't be imported directly in vitest, so
// the ingest route is asserted at the source level; pure helpers in
// lib/email/inbound.ts and lib/email/webhook-verify.ts have real unit tests
// in email-v2-inbound.test.ts / email-v2-webhook-verify.test.ts.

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
await import('../../lib/db/queries/email-messages')
await import('../../lib/db/queries/tickets')

describe('schema: email_messages', () => {
  it('defines the emailMessages table with the threading/idempotency columns', async () => {
    const { emailMessages } = await import('../../lib/db/schema')
    const cols = emailMessages as unknown as Record<string, unknown>
    for (const col of ['rfcMessageId', 'providerMessageId', 'inReplyTo', 'ticketId', 'status', 'direction']) {
      expect(cols, col).toHaveProperty(col)
    }
  })

  it('migration file creates email_messages with a unique rfc_message_id and provider_message_id', () => {
    const sql = readSrc('drizzle/0014_email_v2.sql')
    expect(sql).toMatch(/rfc_message_id TEXT NOT NULL UNIQUE/)
    expect(sql).toMatch(/provider_message_id TEXT UNIQUE/)
  })

  it('the platform-hosted inbound address column was removed (never provisioned — see drizzle/0033)', async () => {
    const { integrations } = await import('../../lib/db/schema')
    const cols = integrations as unknown as Record<string, unknown>
    expect(cols).not.toHaveProperty('inboundAddress')
    const sql = readSrc('drizzle/0033_remove_platform_hosted_email.sql')
    expect(sql).toMatch(/DROP COLUMN IF EXISTS inbound_address/)
  })
})

describe('email-messages query layer', () => {
  it('exports the idempotency, threading, and status functions', async () => {
    const q = await import('../../lib/db/queries/email-messages')
    for (const fn of [
      'claimInboundEmail',
      'recordOutboundEmail',
      'updateEmailMessageStatus',
      'setEmailMessageTicket',
      'findTicketByMessageIds',
      'getLatestInboundForTicket',
      'countRecentAutomatedRepliesTo',
      'markStatusByProviderMessageId',
    ]) {
      expect(typeof (q as Record<string, unknown>)[fn], fn).toBe('function')
    }
  })

  it('claimInboundEmail keys on rfc_message_id and only takes back a message that never finished (idempotency gate)', () => {
    const src = readSrc('lib/db/queries/email-messages.ts')
    const fnStart = src.indexOf('export async function claimInboundEmail')
    const fnBody = src.slice(fnStart, src.indexOf('export async function releaseInboundEmail'))
    expect(fnBody).toContain('target: [emailMessages.orgId, emailMessages.rfcMessageId]')
    expect(fnBody).toContain("eq(emailMessages.status, 'received')")
    expect(fnBody).toContain("eq(emailMessages.direction, 'in')")
    expect(fnBody).toContain('lt(emailMessages.claimedAt, staleBefore)')
  })

  it('findTicketByMessageIds scopes the lookup by orgId (no cross-org thread matches)', () => {
    const src = readSrc('lib/db/queries/email-messages.ts')
    const fnStart = src.indexOf('export async function findTicketByMessageIds')
    const fnBody = src.slice(fnStart, fnStart + 500)
    expect(fnBody).toContain('eq(emailMessages.orgId, orgId)')
  })
})

describe('tickets query layer: customer follow-up handling', () => {
  it('exports recordCustomerReply', async () => {
    const q = await import('../../lib/db/queries/tickets')
    expect(typeof q.recordCustomerReply).toBe('function')
  })

  it('reopens a resolved/closed ticket on a customer reply', () => {
    const src = readSrc('lib/db/queries/tickets.ts')
    const fnStart = src.indexOf('export async function recordCustomerReply')
    const fnBody = src.slice(fnStart, fnStart + 2400)
    expect(fnBody).toMatch(/resolved[\s\S]*closed|closed[\s\S]*resolved/)
    expect(fnBody).toContain("status: 'open'")
    expect(fnBody).toContain("eventType: 'customer_reply'")
  })
})

describe('ingest route: guard chain and threading', () => {
  const src = () => readSrc('app/api/email/ingest/route.ts')

  it('verifies the Resend/Svix webhook signature before trusting the payload', () => {
    expect(src()).toContain('verifyResendWebhook')
  })

  it('still supports the legacy BYO-provider shared-secret path', () => {
    expect(src()).toContain('getIntegrationByBotSecret')
    expect(src()).toContain('x-email-webhook-secret')
  })

  it('the platform-hosted inbound-address resolution path was removed — Resend webhook now only handles delivery-status events', () => {
    const s = src()
    expect(s).not.toContain('getIntegrationByInboundAddress')
    expect(s).toContain('handleDeliveryEvent')
  })

  it('runs loop detection before the idempotency insert', () => {
    const s = src()
    const loopIdx = s.indexOf('detectAutoResponse(')
    const idempotencyIdx = s.indexOf('Idempotency gate')
    expect(loopIdx).toBeGreaterThan(-1)
    expect(idempotencyIdx).toBeGreaterThan(-1)
    expect(loopIdx).toBeLessThan(idempotencyIdx)
  })

  it('drops duplicate deliveries via claimInboundEmail returning null', () => {
    const s = src()
    expect(s).toContain('if (!claimed)')
  })

  it('gates on spam verdict after the idempotency insert', () => {
    const s = src()
    const idempotencyIdx = s.indexOf('Idempotency gate')
    const spamIdx = s.indexOf("if (spamVerdict)")
    expect(spamIdx).toBeGreaterThan(idempotencyIdx)
  })

  it('applies a per-sender automated reply limit as a loop-guard backstop', () => {
    expect(src()).toContain('countRecentAutomatedRepliesTo')
    expect(src()).toContain('AUTOMATED_REPLY_MAX')
  })

  it('falls back to HTML-to-text when no plain-text body is present', () => {
    expect(src()).toContain('htmlToText(rawHtml)')
  })

  it('resolves conversation threading via collectThreadIds + findTicketByMessageIds', () => {
    expect(src()).toContain('collectThreadIds(inReplyToHeader, referencesHeader)')
    expect(src()).toContain('findTicketByMessageIds(threadIds, orgId)')
  })

  it('appends matched threads as a customer reply instead of opening a new ticket', () => {
    expect(src()).toContain('recordCustomerReply(existingTicketId')
  })

  it('handles outbound delivery-status webhooks (bounced/complained/delayed) separately from inbound mail', () => {
    const s = src()
    expect(s).toContain('handleDeliveryEvent')
    expect(s).toContain('markStatusByProviderMessageId')
  })

  it('enforces a request size cap and a per-org rate limit', () => {
    const s = src()
    expect(s).toContain('MAX_BODY_BYTES')
    expect(s).toContain('rateLimitShared(')
  })
})

describe('outbound reply: real Message-ID + References threading', () => {
  const src = () => readSrc('lib/email/reply.ts')

  it('mints and sends an explicit RFC Message-ID header', () => {
    expect(src()).toContain("{ 'Message-ID': rfcMessageId }")
  })

  it('sets In-Reply-To and a full References chain when replying within a thread', () => {
    const s = src()
    expect(s).toContain("headers['In-Reply-To'] = thread.rfc_message_id")
    expect(s).toContain("headers['References'] = references")
    expect(s).toContain('collectThreadIds(thread.in_reply_to, thread.references)')
  })

  it('echoes the original subject with a Re: prefix', () => {
    expect(src()).toContain("`Re: ${subjectBase}`")
  })

  it('persists the send via recordOutboundEmail, including the provider id for delivery-status matching', () => {
    const s = src()
    expect(s).toContain('recordOutboundEmail(')
    expect(s).toContain('providerMessageId: data?.id ?? null')
  })
})

describe('zero-setup platform-hosted email removed (never provisioned — inbox.answerloops.app was NXDOMAIN)', () => {
  it('connectPlatformEmailAction and its helpers no longer exist', () => {
    const src = readSrc('lib/actions/integrations.ts')
    expect(src).not.toContain('connectPlatformEmailAction')
    expect(src).not.toContain('generateUniqueInboundAddress')
    expect(src).not.toContain('slugifyForEmail')
  })

  it('the onboarding wizard no longer offers a one-click email connect step', () => {
    const src = readSrc('app/onboarding/wizard.tsx')
    expect(src).not.toContain('connectPlatformEmailAction')
    expect(src).not.toContain('EmailFlow')
  })
})
