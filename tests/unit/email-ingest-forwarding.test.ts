import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// How customer email reaches the right workspace when the company's main
// support address lives on Google Workspace or Microsoft 365 and only a
// support subdomain is verified in answerLoops (here, help.codesocial.example):
//
// - mail written straight to the verified subdomain becomes a ticket,
// - mail forwarded to a verified-subdomain address becomes a ticket when the
//   address it was forwarded to is among the recipients the provider reports,
// - mail whose recipients are only the unverified main address is not
//   delivered to any workspace: it is acknowledged and dropped, so a forward
//   rule that rewrites the recipients away from the verified domain does not
//   work, and the setup has to use a subdomain or a forward that keeps it.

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


const verifiedDomains: Record<string, number> = { 'help.codesocial.example': 12 }

function resendReceived(recipients: { to?: string[]; cc?: string[]; bcc?: string[] }) {
  return new Request('http://localhost/api/email/ingest', {
    method: 'POST',
    headers: { 'svix-id': 'msg_1', 'svix-timestamp': '1700000000', 'svix-signature': 'v1,<signature>', 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'email.received', data: { email_id: 'received-1', ...recipients } }),
  })
}

const verifiedHeaders = { 'message-id': '<new-1@member.example>', 'authentication-results': 'mx.receiver.example; dmarc=pass' }

function retrievedEmail(to: string[]) {
  return {
    data: {
      from: 'Member <member@member.example>',
      to,
      subject: 'How do I join the next event?',
      text: 'I could not find the sign-up link for the next community event.',
      html: '',
      message_id: '<new-1@member.example>',
      headers: verifiedHeaders,
    },
    error: null,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv('RESEND_WEBHOOK_SECRET', '<webhook-secret>')
  vi.stubEnv('RESEND_API_KEY', '<api-key>')
  vi.stubEnv('DEPLOYMENT_MODE', 'cloud')
  h.getIntegration.mockImplementation(async (orgId: number) => ({ org_id: orgId, platform: 'email', enabled: 1 }))
  h.getEmailDomainByDomain.mockImplementation(async (domain: string) =>
    domain in verifiedDomains ? { domain, org_id: verifiedDomains[domain], status: 'verified' } : null,
  )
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

describe('customer email for a workspace that verified a support subdomain', () => {
  it('becomes a ticket for that workspace when written to the verified subdomain', async () => {
    h.receivingGet.mockResolvedValue(retrievedEmail(['support@help.codesocial.example']))
    const { POST } = await route()

    const res = await POST(resendReceived({ to: ['support@help.codesocial.example'] }) as never)

    expect(res.status).toBe(200)
    expect(h.processCommunityMessage).toHaveBeenCalledTimes(1)
    expect(h.claimInboundEmail).toHaveBeenCalledWith(expect.objectContaining({ orgId: 12 }))
  })

  it('becomes a ticket when it was forwarded from the main address to the verified subdomain', async () => {
    // The provider reports the address it was forwarded to among the recipients.
    h.receivingGet.mockResolvedValue(retrievedEmail(['support@codesocial.example', 'support@help.codesocial.example']))
    const { POST } = await route()

    const res = await POST(
      resendReceived({ to: ['support@codesocial.example'], bcc: ['support@help.codesocial.example'] }) as never,
    )

    expect(res.status).toBe(200)
    expect(h.processCommunityMessage).toHaveBeenCalledTimes(1)
    expect(h.claimInboundEmail).toHaveBeenCalledWith(expect.objectContaining({ orgId: 12 }))
  })

  it('is acknowledged but not delivered to any workspace when no recipient is on a verified domain', async () => {
    // A forward that leaves only the original, unverified main address in the
    // recipient list: nothing connects the message to the workspace.
    h.receivingGet.mockResolvedValue(retrievedEmail(['support@codesocial.example']))
    const { POST } = await route()

    const res = await POST(resendReceived({ to: ['support@codesocial.example'] }) as never)

    expect(res.status).toBe(200)
    expect(h.processCommunityMessage).not.toHaveBeenCalled()
    expect(h.claimInboundEmail).not.toHaveBeenCalled()
    expect(h.receivingGet).not.toHaveBeenCalled()
    expect(h.logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('no verified answerLoops domain among its recipients'),
      expect.anything(),
    )
  })

  it('never delivers to a workspace that has not verified any domain', async () => {
    h.receivingGet.mockResolvedValue(retrievedEmail(['support@elsewhere.example']))
    const { POST } = await route()

    await POST(resendReceived({ to: ['support@elsewhere.example'] }) as never)

    expect(h.processCommunityMessage).not.toHaveBeenCalled()
  })

  it.each(['Fwd: Export', 'FW: Export', 'WG: Export'])('keeps the message a customer forwarded in the ticket: %s', async (subject) => {
    const text = [
      'Can you look at this?',
      '',
      '_'.repeat(32),
      'From: Ana <ana@member.example>',
      'Sent: Monday, December 28, 2026 9:14 AM',
      'To: Member <member@member.example>',
      'Subject: Export',
      '',
      'The export stops at 40%.',
    ].join('\n')
    const email = retrievedEmail(['support@help.codesocial.example'])
    const headers = { ...email.data.headers, 'in-reply-to': '<ana-1@member.example>' }
    h.receivingGet.mockResolvedValue({ ...email, data: { ...email.data, subject, text, headers } })
    const { POST } = await route()

    await POST(resendReceived({ to: ['support@help.codesocial.example'] }) as never)

    expect(JSON.stringify(h.processCommunityMessage.mock.calls[0])).toContain('The export stops at 40%.')
  })

  it('leaves the quoted thread out of an HTML-only reply', async () => {
    // No "Re:" in the subject, so only the thread header says it is a reply.
    // Only the HTML says where the quote starts.
    const html =
      '<div dir="ltr">Still stops at 40%.</div><br><div class="gmail_quote">' +
      '<div class="gmail_attr">On Mon, Dec 28, 2026 at 9:14 AM Support &lt;support@help.codesocial.example&gt; wrote:<br></div>' +
      '<blockquote class="gmail_quote"><div>Please clear your cache.</div></blockquote></div>'
    const email = retrievedEmail(['support@help.codesocial.example'])
    const headers = { ...email.data.headers, 'in-reply-to': '<answer-1@help.codesocial.example>' }
    h.receivingGet.mockResolvedValue({ ...email, data: { ...email.data, subject: 'Export', text: '', html, headers } })
    const { POST } = await route()

    await POST(resendReceived({ to: ['support@help.codesocial.example'] }) as never)

    expect(h.processCommunityMessage).toHaveBeenCalledWith(expect.objectContaining({ content: 'Export\n\nStill stops at 40%.' }), 12)
  })
})
