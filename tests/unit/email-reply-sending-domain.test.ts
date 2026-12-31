import { describe, it, expect, vi, beforeEach } from 'vitest'

// With several support domains, a reply is sent from the domain the customer
// wrote to, as plain `support@` on the subdomain the owner chose. The
// customer's own choice of local part never reaches the From header.

const h = vi.hoisted(() => ({
  resendSend: vi.fn(),
  getIntegration: vi.fn(),
  getSendingDomain: vi.fn(),
  getLatestInboundForTicket: vi.fn(),
  recordOutboundEmail: vi.fn(async () => {}),
  getEmailOauthConnection: vi.fn(),
}))

vi.mock('resend', () => ({
  Resend: class {
    emails = { send: h.resendSend }
    constructor(_key: string) {}
  },
}))
vi.mock('@/lib/db/queries/integrations', () => ({ getIntegration: h.getIntegration }))
vi.mock('@/lib/db/queries/email-domains', () => ({ getSendingDomain: h.getSendingDomain }))
vi.mock('@/lib/db/queries/email-oauth', () => ({ getEmailOauthConnection: h.getEmailOauthConnection, markEmailOauthDisconnected: vi.fn() }))
vi.mock('@/lib/db/queries/email-messages', () => ({ getLatestInboundForTicket: h.getLatestInboundForTicket, recordOutboundEmail: h.recordOutboundEmail }))
vi.mock('@/lib/email/gmail', () => ({ getValidGmailAccessToken: vi.fn(), sendGmail: vi.fn() }))
vi.mock('@/lib/email/outlook', () => ({ getValidOutlookAccessToken: vi.fn(), sendOutlook: vi.fn() }))
vi.mock('@/lib/email/send', () => ({ notifyAdminsOauthDisconnected: vi.fn() }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))

import { sendEmailReply } from '@/lib/email/reply'

const inbound = (toAddr: string) => ({
  from_addr: 'member@example.com',
  to_addr: toAddr,
  subject: 'Help',
  rfc_message_id: '<in-1@example.com>',
  in_reply_to: null,
  references: null,
})

beforeEach(() => {
  vi.clearAllMocks()
  process.env.RESEND_API_KEY = '<test-api-key>'
  h.getIntegration.mockResolvedValue({ enabled: 1, email_send_method: 'domain' })
  h.getEmailOauthConnection.mockResolvedValue(null)
  h.resendSend.mockResolvedValue({ data: { id: 'msg_1' }, error: null })
})

describe('which domain a reply is sent from', () => {
  it('asks for the domain the customer wrote to', async () => {
    h.getLatestInboundForTicket.mockResolvedValue(inbound('support@community.acme.com'))
    h.getSendingDomain.mockResolvedValue({ domain: 'community.acme.com', status: 'verified' })

    await sendEmailReply('member@example.com', 'Hello', 7, 42)

    expect(h.getSendingDomain).toHaveBeenCalledWith(7, 'community.acme.com')
    const sent = h.resendSend.mock.calls[0][0]
    expect(sent.from).toBe('support@community.acme.com')
    // The reply already comes from the address they wrote to, so no separate
    // Reply-To is needed: answering it goes straight back to the same ticket.
    expect(sent.replyTo).toBeUndefined()
  })

  it('never copies the customer-chosen local part into the sender', async () => {
    h.getLatestInboundForTicket.mockResolvedValue(inbound('ceo@community.acme.com'))
    h.getSendingDomain.mockResolvedValue({ domain: 'community.acme.com', status: 'verified' })

    await sendEmailReply('member@example.com', 'Hello', 7, 42)

    const sent = h.resendSend.mock.calls[0][0]
    expect(sent.from).toBe('support@community.acme.com')
    expect(sent.from).not.toMatch(/ceo/)
  })

  it('falls back to the workspace default domain when the customer wrote to none of its domains', async () => {
    h.getLatestInboundForTicket.mockResolvedValue(inbound('someone@elsewhere.test'))
    h.getSendingDomain.mockResolvedValue({ domain: 'help.acme.com', status: 'verified' })

    await sendEmailReply('member@example.com', 'Hello', 7, 42)

    expect(h.getSendingDomain).toHaveBeenCalledWith(7, 'elsewhere.test')
    expect(h.resendSend).toHaveBeenCalledWith(expect.objectContaining({ from: 'support@help.acme.com' }), expect.anything())
  })

  it('adds no display name, whichever address it sends from', async () => {
    h.getLatestInboundForTicket.mockResolvedValue(inbound('support@help.acme.com'))
    h.getSendingDomain.mockResolvedValue(null)

    await sendEmailReply('member@example.com', 'Hello', 7, 42)

    expect(h.resendSend.mock.calls[0][0].from).not.toMatch(/[<>"]/)
  })
})
