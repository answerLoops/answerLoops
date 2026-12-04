import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Route-level behaviour that keeps inbound email from being lost:
// - a delivery that fails part way releases its claim and asks for a retry,
// - an email reaches every workspace whose verified domain it was sent to,
//   whether that address is first, in Cc, or further down the list,
// - a sender past the automated reply limit still gets a ticket, held for a
//   person, instead of the email being dropped.

const h = vi.hoisted(() => ({
  getIntegrationByBotSecret: vi.fn(),
  getIntegration: vi.fn(),
  getEmailDomainByDomain: vi.fn(),
  processCommunityMessage: vi.fn(),
  recordCustomerReply: vi.fn(),
  getTicketById: vi.fn(),
  updateTicketAIDraftStatus: vi.fn(),
  createNotification: vi.fn(),
  claimInboundEmail: vi.fn(),
  releaseInboundEmail: vi.fn(),
  updateEmailMessageStatus: vi.fn(),
  setEmailMessageTicket: vi.fn(),
  findTicketByMessageIds: vi.fn(),
  countRecentAutomatedRepliesTo: vi.fn(),
  receivingGet: vi.fn(),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

vi.mock('@/lib/db/queries/integrations', () => ({
  getIntegrationByBotSecret: h.getIntegrationByBotSecret,
  getIntegration: h.getIntegration,
  parseChannelIds: () => [],
}))
vi.mock('@/lib/db/queries/email-domains', () => ({ getEmailDomainByDomain: h.getEmailDomainByDomain }))
vi.mock('@/lib/ingest/pipeline', () => ({ processCommunityMessage: h.processCommunityMessage }))
vi.mock('@/lib/db/queries/tickets', () => ({
  recordCustomerReply: h.recordCustomerReply,
  getTicketById: h.getTicketById,
  updateTicketAIDraftStatus: h.updateTicketAIDraftStatus,
}))
vi.mock('@/lib/db/queries/notifications', () => ({ createNotification: h.createNotification }))
vi.mock('@/lib/db/queries/email-messages', () => ({
  claimInboundEmail: h.claimInboundEmail,
  releaseInboundEmail: h.releaseInboundEmail,
  updateEmailMessageStatus: h.updateEmailMessageStatus,
  setEmailMessageTicket: h.setEmailMessageTicket,
  findTicketByMessageIds: h.findTicketByMessageIds,
  countRecentAutomatedRepliesTo: h.countRecentAutomatedRepliesTo,
  markStatusByProviderMessageId: vi.fn(),
}))
vi.mock('@/lib/ratelimit', () => ({ rateLimitShared: vi.fn(async () => ({ ok: true })) }))
vi.mock('@/lib/email/webhook-verify', () => ({ verifyResendWebhook: () => true }))
vi.mock('@/lib/tickets/notify-activity', () => ({ notifyTicketActivity: vi.fn() }))
vi.mock('@/lib/logger', () => ({ logger: h.logger }))
vi.mock('resend', () => ({
  Resend: class {
    emails = { receiving: { get: h.receivingGet } }
  },
}))

// Passing sender checks, so a new conversation is not held for that reason.
const verifiedHeaders = [
  { name: 'Message-ID', value: '<new-1@customer.example>' },
  { name: 'Authentication-Results', value: 'mx.receiver.example; dmarc=pass' },
]

function legacyInbound(extra: Record<string, unknown> = {}) {
  return new Request('http://localhost/api/email/ingest', {
    method: 'POST',
    headers: { 'x-email-webhook-secret': 'org-secret', 'content-type': 'application/json' },
    body: JSON.stringify({
      from: 'Jane Customer <jane@customer.example>',
      to: 'support@acme.example',
      subject: 'Export fails',
      text: 'The CSV export fails with an error every time I try it.',
      headers: verifiedHeaders,
      ...extra,
    }),
  })
}

function resendReceived(recipients: { to?: string[]; cc?: string[]; bcc?: string[] }) {
  return new Request('http://localhost/api/email/ingest', {
    method: 'POST',
    headers: { 'svix-id': 'msg_1', 'svix-timestamp': '1700000000', 'svix-signature': 'v1,<signature>', 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'email.received', data: { email_id: 'received-1', ...recipients } }),
  })
}

const verifiedDomains: Record<string, number> = { 'acme.example': 3, 'globex.example': 4 }

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv('RESEND_WEBHOOK_SECRET', '<webhook-secret>')
  vi.stubEnv('RESEND_API_KEY', '<api-key>')
  vi.stubEnv('DEPLOYMENT_MODE', 'cloud')
  h.getIntegrationByBotSecret.mockResolvedValue({ org_id: 3, platform: 'email', enabled: 1 })
  h.getIntegration.mockImplementation(async (orgId: number) => ({ org_id: orgId, platform: 'email', enabled: 1 }))
  h.getEmailDomainByDomain.mockImplementation(async (domain: string) =>
    domain in verifiedDomains ? { domain, org_id: verifiedDomains[domain], status: 'verified' } : null,
  )
  h.receivingGet.mockResolvedValue({
    data: {
      from: 'Jane Customer <jane@customer.example>',
      to: ['support@acme.example'],
      subject: 'Export fails',
      text: 'The CSV export fails with an error every time I try it.',
      html: '',
      message_id: '<new-1@customer.example>',
      headers: { 'message-id': '<new-1@customer.example>', 'authentication-results': 'mx.receiver.example; dmarc=pass' },
    },
    error: null,
  })
  h.claimInboundEmail.mockImplementation(async (input: { orgId: number }) => ({ id: input.orgId * 100 }))
  h.findTicketByMessageIds.mockResolvedValue(null)
  h.getTicketById.mockResolvedValue(null)
  h.countRecentAutomatedRepliesTo.mockResolvedValue(0)
  h.processCommunityMessage.mockResolvedValue({ ticket_id: 500 })
})

afterEach(() => {
  vi.unstubAllEnvs()
})

const route = () => import('@/app/api/email/ingest/route')

describe('a delivery that fails part way', () => {
  it('releases its claim and asks the provider to retry instead of losing the email', async () => {
    h.processCommunityMessage.mockRejectedValueOnce(new Error('database unavailable'))
    const { POST } = await route()
    const res = await POST(legacyInbound() as never)
    expect(res.status).toBe(500)
    expect(h.releaseInboundEmail).toHaveBeenCalledWith(300)
    expect(h.updateEmailMessageStatus).not.toHaveBeenCalledWith(300, 'processed')
  })

  it('still asks for a retry when releasing the claim fails too', async () => {
    h.processCommunityMessage.mockRejectedValueOnce(new Error('database unavailable'))
    h.releaseInboundEmail.mockRejectedValueOnce(new Error('still unavailable'))
    const { POST } = await route()
    expect((await POST(legacyInbound() as never)).status).toBe(500)
  })

  it('finishes the email on the retry and marks it processed', async () => {
    h.processCommunityMessage.mockRejectedValueOnce(new Error('database unavailable'))
    const { POST } = await route()
    await POST(legacyInbound() as never)
    const res = await POST(legacyInbound() as never)
    expect(res.status).toBe(200)
    expect(h.setEmailMessageTicket).toHaveBeenCalledWith(300, 500)
    expect(h.updateEmailMessageStatus).toHaveBeenCalledWith(300, 'processed')
  })

  it('does nothing for a delivery of an email that is finished or being worked on', async () => {
    h.claimInboundEmail.mockResolvedValueOnce(null)
    const { POST } = await route()
    const res = await POST(legacyInbound() as never)
    expect(res.status).toBe(200)
    expect(h.processCommunityMessage).not.toHaveBeenCalled()
    expect(h.updateEmailMessageStatus).not.toHaveBeenCalled()
  })

  it('records a looping email as rejected through the same claim', async () => {
    const { POST } = await route()
    await POST(legacyInbound({ headers: [...verifiedHeaders, { name: 'Auto-Submitted', value: 'auto-replied' }] }) as never)
    expect(h.claimInboundEmail).toHaveBeenCalledTimes(1)
    expect(h.updateEmailMessageStatus).toHaveBeenCalledWith(300, 'rejected_loop')
    expect(h.processCommunityMessage).not.toHaveBeenCalled()
  })
})

describe('which workspace receives an email', () => {
  it('finds the support address when it is not the first recipient', async () => {
    const { POST } = await route()
    const res = await POST(resendReceived({ to: ['colleague@gmail.example', 'support@acme.example'] }) as never)
    expect(res.status).toBe(200)
    expect(h.claimInboundEmail).toHaveBeenCalledWith(expect.objectContaining({ orgId: 3, toAddr: 'support@acme.example' }))
    expect(h.processCommunityMessage).toHaveBeenCalledWith(expect.anything(), 3)
  })

  it('finds the support address in Cc', async () => {
    const { POST } = await route()
    await POST(resendReceived({ to: ['colleague@gmail.example'], cc: ['Acme Support <Support@Acme.example>'] }) as never)
    expect(h.claimInboundEmail).toHaveBeenCalledWith(expect.objectContaining({ orgId: 3, toAddr: 'support@acme.example' }))
  })

  it('delivers once to each workspace the email was sent to', async () => {
    const { POST } = await route()
    await POST(resendReceived({ to: ['support@acme.example', 'help@acme.example'], cc: ['support@globex.example'] }) as never)
    expect(h.claimInboundEmail.mock.calls.map(([input]) => input.orgId)).toEqual([3, 4])
    expect(h.receivingGet).toHaveBeenCalledTimes(1)
  })

  it('asks for a retry when one workspace fails, while the others finish', async () => {
    h.processCommunityMessage.mockImplementation(async (_payload: unknown, orgId: number) => {
      if (orgId === 4) throw new Error('database unavailable')
      return { ticket_id: 500 }
    })
    const { POST } = await route()
    const res = await POST(resendReceived({ to: ['support@acme.example', 'support@globex.example'] }) as never)
    expect(res.status).toBe(500)
    expect(h.updateEmailMessageStatus).toHaveBeenCalledWith(300, 'processed')
    expect(h.releaseInboundEmail).toHaveBeenCalledWith(400)
  })

  it('skips a workspace whose email channel is turned off', async () => {
    h.getIntegration.mockImplementation(async (orgId: number) => (orgId === 3 ? { org_id: 3, enabled: 0 } : { org_id: orgId, enabled: 1 }))
    const { POST } = await route()
    await POST(resendReceived({ to: ['support@acme.example', 'support@globex.example'] }) as never)
    expect(h.claimInboundEmail.mock.calls.map(([input]) => input.orgId)).toEqual([4])
  })

  it('ignores unverified domains and the platform’s own domains, without fetching the email', async () => {
    h.getEmailDomainByDomain.mockImplementation(async (domain: string) =>
      domain === 'pending.example' ? { domain, org_id: 9, status: 'pending' } : { domain, org_id: 9, status: 'verified' },
    )
    const { POST } = await route()
    const res = await POST(resendReceived({ to: ['support@pending.example', 'hello@answerloops.com'] }) as never)
    expect(res.status).toBe(200)
    expect(h.getEmailDomainByDomain).not.toHaveBeenCalledWith('answerloops.com')
    expect(h.receivingGet).not.toHaveBeenCalled()
    expect(h.claimInboundEmail).not.toHaveBeenCalled()
  })
})

describe('the automated reply limit', () => {
  it('holds a new conversation for a person once the sender has had 5 automated replies this hour', async () => {
    h.countRecentAutomatedRepliesTo.mockResolvedValue(5)
    const { POST } = await route()
    const res = await POST(legacyInbound() as never)
    expect(res.status).toBe(200)
    expect(h.processCommunityMessage).toHaveBeenCalled()
    expect(h.updateTicketAIDraftStatus).toHaveBeenCalledWith(500, 'needs_human', undefined, 'reply_limit_reached')
    expect(h.createNotification).toHaveBeenCalledWith('new_question', expect.stringContaining('jane@customer.example'), 500, 3)
    expect(h.updateEmailMessageStatus).toHaveBeenCalledWith(300, 'processed')
    expect(h.updateEmailMessageStatus).not.toHaveBeenCalledWith(300, 'rejected_filter')
  })

  it('answers normally below the limit', async () => {
    h.countRecentAutomatedRepliesTo.mockResolvedValue(4)
    const { POST } = await route()
    await POST(legacyInbound() as never)
    expect(h.processCommunityMessage).toHaveBeenCalled()
    expect(h.updateTicketAIDraftStatus).not.toHaveBeenCalled()
  })

  it('counts automated replies to the sender from the last hour', async () => {
    const now = Date.now()
    const { POST } = await route()
    await POST(legacyInbound() as never)
    const [orgId, sender, sinceIso] = h.countRecentAutomatedRepliesTo.mock.calls[0]
    expect([orgId, sender]).toEqual([3, 'jane@customer.example'])
    expect(Math.abs(now - 60 * 60 * 1000 - Date.parse(sinceIso))).toBeLessThan(5000)
  })

  it('shows the unverified sender reason when both apply', async () => {
    h.countRecentAutomatedRepliesTo.mockResolvedValue(9)
    const { POST } = await route()
    await POST(legacyInbound({ headers: [{ name: 'Message-ID', value: '<new-1@customer.example>' }] }) as never)
    expect(h.updateTicketAIDraftStatus).toHaveBeenCalledTimes(1)
    expect(h.updateTicketAIDraftStatus).toHaveBeenCalledWith(500, 'needs_human', undefined, 'unverified_sender')
  })

  it('does not apply to a reply added to the customer’s existing ticket', async () => {
    h.countRecentAutomatedRepliesTo.mockResolvedValue(9)
    h.findTicketByMessageIds.mockResolvedValue(77)
    h.getTicketById.mockResolvedValue({ id: 77, org_ticket_number: 12, source_author_id: 'jane@customer.example' })
    h.recordCustomerReply.mockResolvedValue(true)
    const { POST } = await route()
    await POST(legacyInbound({ headers: [...verifiedHeaders, { name: 'In-Reply-To', value: '<answer@acme.example>' }] }) as never)
    expect(h.recordCustomerReply).toHaveBeenCalled()
    expect(h.updateTicketAIDraftStatus).not.toHaveBeenCalled()
  })
})

describe('the sender address', () => {
  it('reads a From value that is only <address>', async () => {
    const { POST } = await route()
    await POST(legacyInbound({ from: '<Jane@Customer.example>' }) as never)
    expect(h.processCommunityMessage).toHaveBeenCalledWith(
      expect.objectContaining({ authorId: 'jane@customer.example', authorName: 'Jane@Customer.example' }),
      3,
    )
  })
})
