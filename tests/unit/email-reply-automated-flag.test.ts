import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// sendEmailReply records every outbound reply it sends, and the email ingest
// route's automated reply limit (countRecentAutomatedRepliesTo) counts only
// rows whose `automated` flag is true. So each of the three send paths
// (platform/domain address via Resend, a connected Gmail mailbox, a connected
// Outlook mailbox) must pass the caller's `automated` value straight through
// to recordOutboundEmail, and default to false when the caller says nothing,
// so a reply a person sent or approved never counts toward the limit.

const {
  resendSend,
  getIntegration,
  getSendingDomain,
  getEmailOauthConnection,
  markEmailOauthDisconnected,
  getLatestInboundForTicket,
  recordOutboundEmail,
  getValidGmailAccessToken,
  sendGmail,
  getValidOutlookAccessToken,
  sendOutlook,
} = vi.hoisted(() => ({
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
}))

vi.mock('resend', () => ({
  Resend: class {
    emails = { send: resendSend }
    constructor(_key: string) {}
  },
}))
vi.mock('@/lib/db/queries/integrations', () => ({ getIntegration }))
vi.mock('@/lib/db/queries/email-domains', () => ({ getSendingDomain }))
vi.mock('@/lib/db/queries/email-oauth', () => ({ getEmailOauthConnection, markEmailOauthDisconnected }))
vi.mock('@/lib/db/queries/email-messages', () => ({ getLatestInboundForTicket, recordOutboundEmail }))
vi.mock('@/lib/email/gmail', () => ({ getValidGmailAccessToken, sendGmail }))
vi.mock('@/lib/email/outlook', () => ({ getValidOutlookAccessToken, sendOutlook }))
vi.mock('@/lib/email/send', () => ({ notifyAdminsOauthDisconnected: vi.fn() }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))

const ORG_ID = 7
const TICKET_ID = 42
const CUSTOMER = 'customer@example.com'

const thread = {
  from_addr: CUSTOMER,
  subject: 'Login trouble',
  rfc_message_id: '<inbound-1@example.com>',
  in_reply_to: null,
  references: null,
}

const gmailConnection = { status: 'connected', provider: 'gmail', mailbox_address: 'help@acme.test' }
const outlookConnection = { status: 'connected', provider: 'outlook', mailbox_address: 'help@acme.test' }

const ORIGINAL_ENV = { ...process.env }

beforeEach(() => {
  vi.clearAllMocks()
  process.env.RESEND_API_KEY = '<resend-api-key>'
  process.env.RESEND_FROM = 'support@platform.test'
  getLatestInboundForTicket.mockResolvedValue(thread)
  // Cleared by hand: clearAllMocks keeps implementations, and a verified domain
  // left over from one case would change which address a later fallback uses.
  getSendingDomain.mockResolvedValue(null)
  resendSend.mockResolvedValue({ data: { id: 'resend-id-1' }, error: null })
  getValidGmailAccessToken.mockResolvedValue('<gmail-access-token>')
  sendGmail.mockResolvedValue({ success: true })
  getValidOutlookAccessToken.mockResolvedValue('<outlook-access-token>')
  sendOutlook.mockResolvedValue({ success: true })
})

afterEach(() => {
  process.env = { ...ORIGINAL_ENV }
})

interface PathCase {
  name: string
  setup: () => void
  sender: () => unknown
  fromAddr: string
}

const paths: PathCase[] = [
  {
    name: 'platform address (Resend)',
    setup: () => getIntegration.mockResolvedValue({ enabled: 1, email_send_method: 'platform' }),
    sender: () => resendSend,
    fromAddr: 'support@platform.test',
  },
  {
    name: 'verified custom domain (Resend)',
    setup: () => {
      getIntegration.mockResolvedValue({ enabled: 1, email_send_method: 'domain' })
      getSendingDomain.mockResolvedValue({ status: 'verified', domain: 'acme.test' })
    },
    sender: () => resendSend,
    fromAddr: 'support@acme.test',
  },
  {
    name: 'connected Gmail mailbox',
    setup: () => {
      getIntegration.mockResolvedValue({ enabled: 1, email_send_method: 'oauth' })
      getEmailOauthConnection.mockResolvedValue(gmailConnection)
    },
    sender: () => sendGmail,
    fromAddr: 'help@acme.test',
  },
  {
    name: 'connected Outlook mailbox',
    setup: () => {
      getIntegration.mockResolvedValue({ enabled: 1, email_send_method: 'oauth' })
      getEmailOauthConnection.mockResolvedValue(outlookConnection)
    },
    sender: () => sendOutlook,
    fromAddr: 'help@acme.test',
  },
]

describe.each(paths)('sendEmailReply records the automated flag — $name', ({ setup, sender, fromAddr }) => {
  beforeEach(() => setup())

  it('records automated: true when answerLoops sends the reply by itself', async () => {
    const { sendEmailReply } = await import('@/lib/email/reply')

    const result = await sendEmailReply(CUSTOMER, 'the answer', ORG_ID, TICKET_ID, true)

    expect(result).not.toBeNull()
    expect(sender()).toHaveBeenCalledTimes(1)
    expect(recordOutboundEmail).toHaveBeenCalledTimes(1)
    expect(recordOutboundEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId: ORG_ID,
        ticketId: TICKET_ID,
        fromAddr: fromAddr,
        toAddr: CUSTOMER,
        automated: true,
      })
    )
  })

  it('records automated: false when the caller passes false explicitly', async () => {
    const { sendEmailReply } = await import('@/lib/email/reply')

    await sendEmailReply(CUSTOMER, 'the answer', ORG_ID, TICKET_ID, false)

    expect(recordOutboundEmail).toHaveBeenCalledTimes(1)
    expect(recordOutboundEmail).toHaveBeenCalledWith(expect.objectContaining({ automated: false }))
  })

  it('records automated: false by default, so a reply a person sent never counts toward the limit', async () => {
    const { sendEmailReply } = await import('@/lib/email/reply')

    await sendEmailReply(CUSTOMER, 'the answer', ORG_ID, TICKET_ID)

    expect(recordOutboundEmail).toHaveBeenCalledTimes(1)
    const [[row]] = recordOutboundEmail.mock.calls as unknown as [[{ automated: unknown }]]
    expect(row.automated).toBe(false)
  })
})

describe('sendEmailReply: an OAuth send that falls back to the platform address keeps the flag', () => {
  it('records automated: true on the Resend fallback after the Gmail send fails', async () => {
    getIntegration.mockResolvedValue({ enabled: 1, email_send_method: 'oauth' })
    getEmailOauthConnection.mockResolvedValue(gmailConnection)
    sendGmail.mockResolvedValue({ error: 'provider unavailable' })
    const { sendEmailReply } = await import('@/lib/email/reply')

    const result = await sendEmailReply(CUSTOMER, 'the answer', ORG_ID, TICKET_ID, true)

    expect(result).not.toBeNull()
    expect(resendSend).toHaveBeenCalledTimes(1)
    expect(recordOutboundEmail).toHaveBeenCalledTimes(1)
    expect(recordOutboundEmail).toHaveBeenCalledWith(
      expect.objectContaining({ fromAddr: 'support@platform.test', automated: true })
    )
  })
})
