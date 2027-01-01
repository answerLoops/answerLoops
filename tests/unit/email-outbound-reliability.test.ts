import { confirmedMessageId } from '@/lib/channels/send-result'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// How sendEmailReply behaves when a connected mailbox cannot send, and which
// address a customer's reply comes back to:
//
// - A send that certainly did not go out falls back to the platform address.
// - A send that may have gone out (no answer from the provider) is not sent
//   again from another address, so the customer never gets it twice.
// - A token the provider says is gone disconnects the mailbox and tells the
//   admins; a temporary token failure leaves the connection alone.
// - Every path sets Reply-To to the address the customer wrote to, unless it
//   is the sending address or a platform domain (which never routes inbound).

const h = vi.hoisted(() => ({
  resendSend: vi.fn(),
  getIntegration: vi.fn(),
  getSendingDomain: vi.fn(),
  getEmailOauthConnection: vi.fn(),
  markEmailOauthDisconnected: vi.fn(),
  getLatestInboundForTicket: vi.fn(),
  recordOutboundEmail: vi.fn(async () => {}),
  getValidGmailAccessToken: vi.fn(),
  sendGmail: vi.fn(),
  getValidOutlookAccessToken: vi.fn(),
  sendOutlook: vi.fn(),
  notifyAdminsOauthDisconnected: vi.fn(),
  getDeploymentMode: vi.fn(() => 'cloud'),
}))

vi.mock('resend', () => ({
  Resend: class {
    emails = { send: h.resendSend }
  },
}))
vi.mock('@/lib/db/queries/integrations', () => ({ getIntegration: h.getIntegration }))
vi.mock('@/lib/db/queries/email-domains', () => ({ getSendingDomain: h.getSendingDomain }))
vi.mock('@/lib/db/queries/email-oauth', () => ({
  getEmailOauthConnection: h.getEmailOauthConnection,
  markEmailOauthDisconnected: h.markEmailOauthDisconnected,
}))
vi.mock('@/lib/db/queries/email-messages', () => ({
  getLatestInboundForTicket: h.getLatestInboundForTicket,
  recordOutboundEmail: h.recordOutboundEmail,
}))
vi.mock('@/lib/email/gmail', () => ({ getValidGmailAccessToken: h.getValidGmailAccessToken, sendGmail: h.sendGmail }))
vi.mock('@/lib/email/outlook', () => ({
  getValidOutlookAccessToken: h.getValidOutlookAccessToken,
  sendOutlook: h.sendOutlook,
}))
vi.mock('@/lib/email/send', () => ({ notifyAdminsOauthDisconnected: h.notifyAdminsOauthDisconnected }))
vi.mock('@/lib/billing/plans', () => ({ getDeploymentMode: h.getDeploymentMode }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))

const ORG_ID = 7
const TICKET_ID = 42
const CUSTOMER = 'customer@example.com'
const WROTE_TO = 'support@acme.test'

const thread = (toAddr: string | null = WROTE_TO) => ({
  from_addr: CUSTOMER,
  to_addr: toAddr,
  subject: 'Login trouble',
  rfc_message_id: '<inbound-1@example.com>',
  in_reply_to: null,
  references: null,
})

const gmail = { status: 'connected', provider: 'gmail', mailbox_address: 'help@acme.test' }
const outlook = { status: 'connected', provider: 'outlook', mailbox_address: 'help@acme.test' }

const ORIGINAL_ENV = { ...process.env }

beforeEach(() => {
  vi.clearAllMocks()
  h.getDeploymentMode.mockReturnValue('cloud')
  process.env.RESEND_API_KEY = '<resend-api-key>'
  process.env.RESEND_FROM = 'support@answerloops.app'
  h.getLatestInboundForTicket.mockResolvedValue(thread())
  h.resendSend.mockResolvedValue({ data: { id: 'resend-id-1' }, error: null })
  h.getValidGmailAccessToken.mockResolvedValue('<gmail-access-token>')
  h.sendGmail.mockResolvedValue({ success: true })
  h.getValidOutlookAccessToken.mockResolvedValue('<outlook-access-token>')
  h.sendOutlook.mockResolvedValue({ success: true })
})

afterEach(() => {
  process.env = { ...ORIGINAL_ENV }
})

const viaMailbox = (connection: typeof gmail | typeof outlook) => {
  h.getIntegration.mockResolvedValue({ enabled: 1, email_send_method: 'oauth' })
  h.getEmailOauthConnection.mockResolvedValue(connection)
}

const send = async () => {
  const { sendEmailReply } = await import('@/lib/email/reply')
  return sendEmailReply(CUSTOMER, 'the answer', ORG_ID, TICKET_ID, true)
}

describe.each([
  ['Gmail', gmail, () => h.sendGmail, () => h.getValidGmailAccessToken],
  ['Outlook', outlook, () => h.sendOutlook, () => h.getValidOutlookAccessToken],
] as const)('a connected %s mailbox that cannot send', (provider, connection, sender, tokenFn) => {
  beforeEach(() => viaMailbox(connection))

  it('falls back to the platform address when the send certainly did not go out', async () => {
    sender().mockResolvedValue({ error: 'refused', outcome: 'not_sent' })

    const result = await send()

    expect(result.outcome).toBe('sent')
    expect(h.resendSend).toHaveBeenCalledTimes(1)
    expect(h.recordOutboundEmail).toHaveBeenCalledTimes(1)
    expect(h.recordOutboundEmail).toHaveBeenCalledWith(expect.objectContaining({ fromAddr: 'support@answerloops.app' }))
  })

  it('does not send again from another address when the reply may already have gone out', async () => {
    sender().mockResolvedValue({ error: 'no answer', outcome: 'unknown' })

    const result = await send()

    expect(result).toEqual({ outcome: 'unknown' })
    expect(sender()).toHaveBeenCalledTimes(1)
    expect(h.resendSend).not.toHaveBeenCalled()
    expect(h.recordOutboundEmail).not.toHaveBeenCalled()
  })

  it('counts as sent, and is not sent again, when only keeping a record of it fails', async () => {
    h.recordOutboundEmail.mockRejectedValueOnce(new Error('database unavailable'))

    const result = await send()

    expect(result.outcome).toBe('sent')
    expect(sender()).toHaveBeenCalledTimes(1)
    expect(h.resendSend).not.toHaveBeenCalled()
  })

  it('disconnects the mailbox and tells the admins when the provider says the grant is gone', async () => {
    tokenFn().mockResolvedValue({ error: 'reauth_required' })

    const result = await send()

    expect(h.markEmailOauthDisconnected).toHaveBeenCalledWith(ORG_ID)
    expect(h.notifyAdminsOauthDisconnected).toHaveBeenCalledWith(ORG_ID, provider.toLowerCase())
    expect(sender()).not.toHaveBeenCalled()
    expect(result.outcome).toBe('sent')
    expect(h.resendSend).toHaveBeenCalledTimes(1)
  })

  it('leaves the connection alone on a temporary token failure, and still sends this reply', async () => {
    tokenFn().mockResolvedValue({ error: 'temporarily_unavailable' })

    const result = await send()

    expect(h.markEmailOauthDisconnected).not.toHaveBeenCalled()
    expect(h.notifyAdminsOauthDisconnected).not.toHaveBeenCalled()
    expect(sender()).not.toHaveBeenCalled()
    expect(result.outcome).toBe('sent')
    expect(h.resendSend).toHaveBeenCalledTimes(1)
  })
})

describe('Reply-To', () => {
  const resendReplyTo = () => (h.resendSend.mock.calls[0] as unknown as [{ replyTo?: string }])[0].replyTo
  const gmailReplyTo = () =>
    (h.sendGmail.mock.calls[0] as unknown as [string, { headers: Record<string, string> }])[1].headers['Reply-To']
  const outlookReplyTo = () => (h.sendOutlook.mock.calls[0] as unknown as [string, { replyTo?: string }])[1].replyTo

  it('points a platform-address reply back at the address the customer wrote to', async () => {
    h.getIntegration.mockResolvedValue({ enabled: 1, email_send_method: 'platform' })
    await send()
    expect(resendReplyTo()).toBe(WROTE_TO)
  })

  it('points a Gmail reply back at the address the customer wrote to', async () => {
    viaMailbox({ ...gmail, mailbox_address: 'agent@acme.test' })
    await send()
    expect(gmailReplyTo()).toBe(WROTE_TO)
  })

  it('points an Outlook reply back at the address the customer wrote to', async () => {
    viaMailbox({ ...outlook, mailbox_address: 'agent@acme.test' })
    await send()
    expect(outlookReplyTo()).toBe(WROTE_TO)
  })

  it('leaves Reply-To off when the customer wrote to the sending address itself', async () => {
    h.getLatestInboundForTicket.mockResolvedValue(thread('Help@Acme.test'))
    viaMailbox(gmail)
    await send()
    expect(gmailReplyTo()).toBeUndefined()

    vi.clearAllMocks()
    h.getLatestInboundForTicket.mockResolvedValue(thread('help@acme.test'))
    viaMailbox(outlook)
    await send()
    expect(outlookReplyTo()).toBeUndefined()
  })

  it('leaves Reply-To off for a platform domain, which never routes back to a workspace', async () => {
    h.getLatestInboundForTicket.mockResolvedValue(thread('someone@inbox.answerloops.app'))
    h.getIntegration.mockResolvedValue({ enabled: 1, email_send_method: 'platform' })
    await send()
    expect(resendReplyTo()).toBeUndefined()
  })

  it('leaves Reply-To off when the address the customer wrote to is unknown or malformed', async () => {
    h.getIntegration.mockResolvedValue({ enabled: 1, email_send_method: 'platform' })
    for (const toAddr of [null, 'not an address', 'a@b.test, c@d.test']) {
      vi.clearAllMocks()
      h.resendSend.mockResolvedValue({ data: { id: 'resend-id-1' }, error: null })
      h.getIntegration.mockResolvedValue({ enabled: 1, email_send_method: 'platform' })
      h.getLatestInboundForTicket.mockResolvedValue(thread(toAddr))
      await send()
      expect(resendReplyTo(), String(toAddr)).toBeUndefined()
    }
  })
})

describe('an Outlook reply', () => {
  it('carries the thread as In-Reply-To and References, and is recorded under a placeholder id', async () => {
    h.getLatestInboundForTicket.mockResolvedValue({ ...thread(), references: '<first@example.com>' })
    viaMailbox(outlook)

    const result = await send()

    const [, params] = h.sendOutlook.mock.calls[0] as unknown as [string, Record<string, string>]
    expect(params.inReplyTo).toBe('<inbound-1@example.com>')
    expect(params.references).toBe('<first@example.com> <inbound-1@example.com>')
    // Exchange assigns the real Message-ID; the placeholder sits on the
    // reserved .invalid domain so it can never match a real one.
    expect(result).toEqual({ outcome: 'sent', messageId: expect.stringMatching(/^<[0-9a-f-]{36}@outlook\.invalid>$/) })
    expect(h.recordOutboundEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        rfcMessageId: confirmedMessageId(result),
        providerMessageId: null,
        inReplyTo: '<inbound-1@example.com>',
        references: '<first@example.com> <inbound-1@example.com>',
      })
    )
  })
})

// A company that receives customer email on a verified domain and also sends
// from its own mailbox has two company addresses. When the mailbox cannot send,
// the reply should come from the domain, not drop to the shared platform
// address the customer has never heard of.
describe('a mailbox that cannot send, on an org with a verified domain', () => {
  beforeEach(() => {
    viaMailbox(gmail)
    h.getSendingDomain.mockResolvedValue({ domain: 'help.acme.test', status: 'verified' })
  })

  it('sends from support at the verified domain instead of the platform address', async () => {
    h.sendGmail.mockResolvedValue({ error: 'refused', outcome: 'not_sent' })

    const result = await send()

    expect(result.outcome).toBe('sent')
    expect(h.resendSend).toHaveBeenCalledWith(expect.objectContaining({ from: 'support@help.acme.test' }), expect.anything())
    expect(h.recordOutboundEmail).toHaveBeenCalledWith(expect.objectContaining({ fromAddr: 'support@help.acme.test' }))
  })

  it('still sends from the platform address when the domain is not verified', async () => {
    h.getSendingDomain.mockResolvedValue(null)
    h.sendGmail.mockResolvedValue({ error: 'refused', outcome: 'not_sent' })

    await send()

    expect(h.resendSend).toHaveBeenCalledWith(expect.objectContaining({ from: 'support@answerloops.app' }), expect.anything())
  })
})
