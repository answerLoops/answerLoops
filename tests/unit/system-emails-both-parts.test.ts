import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { Ticket } from '@/types'

// Every email answerLoops sends on its own behalf goes out with an HTML part
// and a plain-text part that carry the same message and links. The founder's
// newsletter notes stay personal (no wordmark); everything else carries it.

const h = vi.hoisted(() => ({
  send: vi.fn(),
  getOrgMembers: vi.fn(),
}))

vi.mock('resend', () => ({
  Resend: class {
    emails = { send: h.send }
  },
}))
vi.mock('@/lib/mock-mode', () => ({ MOCK_EXTERNALS: false }))
vi.mock('@/lib/db/queries/members', () => ({ getOrgMembers: h.getOrgMembers }))
vi.mock('@/lib/newsletter/confirm-token', () => ({ mintNewsletterConfirmToken: () => '<confirm-token>' }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))

const ORIGINAL_ENV = { ...process.env }
const HOSTILE = '<b>Ada</b> & "Co"'

const ticket = {
  id: 9,
  org_ticket_number: 12,
  priority: 'critical',
  ai_summary: `Export fails for ${HOSTILE}`,
  content: 'Export fails',
  source_author_name: HOSTILE,
  resolution_notes: 'Fixed the export',
} as unknown as Ticket

interface Sent {
  subject: string
  html: string
  text: string
  to: string[]
  from: string
  replyTo?: string
}

const lastSent = (): Sent => h.send.mock.calls.at(-1)![0] as Sent

beforeEach(() => {
  vi.clearAllMocks()
  process.env.RESEND_API_KEY = '<resend-api-key>'
  process.env.APP_URL = 'https://app.test'
  process.env.SIGNUP_ALERT_EMAIL = 'ops@acme.test'
  delete process.env.RESEND_FROM
  h.send.mockResolvedValue({ data: { id: 'id-1' }, error: null })
  h.getOrgMembers.mockResolvedValue([
    { email: 'owner@acme.test', role: 'owner' },
    { email: 'member@acme.test', role: 'member' },
  ])
})

afterEach(() => {
  process.env = { ...ORIGINAL_ENV }
})

type Case = {
  name: string
  send: () => Promise<unknown>
  /** Strings both parts must contain. */
  says: string[]
  personal?: boolean
}

const cases: Case[] = [
  {
    name: 'new ticket',
    send: async () => (await import('@/lib/email/send')).sendNewTicketEmail(ticket, 7),
    says: ['New community ticket #12', 'https://app.test/tickets/12', 'Export fails for'],
  },
  {
    name: 'ticket resolved',
    send: async () => (await import('@/lib/email/send')).sendTicketResolvedEmail(ticket, 'Sam', 7),
    says: ['Ticket #12 resolved', 'Fixed the export', 'https://app.test/tickets/12'],
  },
  {
    name: 'welcome',
    send: async () => (await import('@/lib/email/send')).sendWelcomeEmail('new@acme.test', 'Ada Lovelace'),
    says: ['Welcome, Ada.', 'https://app.test/dashboard', 'support@answerloops.com'],
  },
  {
    name: 'signup alert',
    send: async () => (await import('@/lib/email/send')).sendSignupAlertEmail({ email: 'new@acme.test', name: null, orgId: 3 }),
    says: ['No name', 'created workspace #3'],
  },
  {
    name: 'trial ending',
    send: async () =>
      (await import('@/lib/email/send')).sendTrialEndingEmail('new@acme.test', 'Ada', {
        kind: '3d',
        endsAt: new Date('2026-12-10T00:00:00Z'),
        checkoutUrl: 'https://app.test/checkout',
      }),
    says: ['Your trial ends in 3 days.', 'Thursday, December 10', 'https://app.test/checkout'],
  },
  {
    name: 'product feedback',
    send: async () => (await import('@/lib/email/send')).sendProductFeedbackNotification({ body: HOSTILE, anonymous: true }),
    says: ['New product feedback', 'Posted anonymously.'],
  },
  {
    name: 'SLA breach',
    send: async () => (await import('@/lib/email/send')).sendSlaBreachEmails([{ id: 1, org_ticket_number: 4 }], 7),
    says: ['SLA breach alert', 'Ticket #4', 'https://app.test/tickets/4', 'https://app.test/tickets'],
  },
  {
    name: 'mailbox disconnected',
    send: async () => (await import('@/lib/email/send')).notifyAdminsOauthDisconnected(7, 'outlook'),
    says: ['Outlook connection lost', 'https://app.test/integrations?tab=email'],
  },
  {
    name: 'widget daily limit',
    send: async () =>
      (await import('@/lib/email/send')).sendWidgetDailyLimitEmail({ orgId: 7, orgName: 'Acme', kind: 'reached', limit: 2500 }),
    says: ['daily limit of 2,500 answers', 'https://app.test/ai-chat'],
  },
  {
    name: 'widget lead',
    send: async () =>
      (await import('@/lib/email/widget-lead')).sendWidgetLeadEmail(['owner@acme.test'], {
        leads: [{ email: 'jane@customer.test', question: 'Do you support SSO?' }],
        moreCount: 0,
        leadsUrl: 'https://app.test/leads',
      }),
    says: ['jane@customer.test', 'Do you support SSO?', 'https://app.test/leads'],
  },
  {
    name: 'canary drift',
    send: async () =>
      (await import('@/lib/email/canary-drift')).sendCanaryDriftEmail(['owner@acme.test'], {
        workspaceName: 'Acme',
        canariesUrl: 'https://app.test/kb?tab=canaries',
        items: [{ question: `Refunds for ${HOSTILE}?`, missing: ['14 days'], stale: [{ phrase: '30 days', articleTitle: 'Old refund policy' }] }],
      }),
    says: ['A canary question stopped passing', '“30 days” is still in “Old refund policy”.', 'https://app.test/kb?tab=canaries'],
  },
  {
    name: 'daily digest',
    send: async () => {
      const { dailyDigestEmail } = await import('@/lib/email/daily-digest')
      const { sendSystemEmail } = await import('@/lib/email/system')
      const email = dailyDigestEmail({
        orgId: 7,
        orgName: HOSTILE,
        kind: 'member',
        counts: { pastTarget: 3, waiting: 0, resolved: 2, leads: 1, canaries: 0, limitEvents: 0, mailboxDisconnected: 0 },
      })
      return sendSystemEmail({ label: 'daily digest', to: 'member@acme.test', subject: email!.subject, blocks: email!.blocks })
    },
    says: [
      'what needs you today',
      '☐ 3 tickets past target',
      'https://app.test/go/7?to=%2Ftickets%3FpastTarget%3D1',
      'https://app.test/go/7?to=%2Fleads',
      '✓ 2 tickets resolved',
      'You can change it in Settings → Team.',
    ],
  },
  {
    name: 'newsletter confirmation',
    send: async () => (await import('@/lib/email/send')).sendNewsletterConfirmation('reader@acme.test', 'tok'),
    says: ['Nathan, Founder of answerLoops', 'https://app.test/unsubscribe?token=tok'],
    personal: true,
  },
  {
    name: 'newsletter confirm request',
    send: async () => (await import('@/lib/newsletter/confirm-email')).sendNewsletterConfirmRequest('reader@acme.test'),
    says: ['Confirm my signup', 'https://app.test/unsubscribe/confirm?token=%3Cconfirm-token%3E'],
    personal: true,
  },
]

describe.each(cases)('$name email', ({ send, says, personal }) => {
  it('sends an HTML part and a plain-text part that say the same thing', async () => {
    await send()
    expect(h.send).toHaveBeenCalledTimes(1)
    const msg = lastSent()
    expect(msg.html.length).toBeGreaterThan(0)
    expect(msg.text.trim().length).toBeGreaterThan(0)
    // No layout markup leaks into the text part (what a person typed stays as typed).
    expect(msg.text).not.toMatch(/<\/?(p|a|div|h1|strong|br|ul|li|span|blockquote)[\s>]/i)
    for (const phrase of says) {
      expect(msg.text, `text: ${phrase}`).toContain(phrase)
      expect(msg.html, `html: ${phrase}`).toContain(phrase.replace(/&/g, '&amp;'))
    }
  })

  it(personal ? 'stays a personal note, without the wordmark' : 'carries the answerLoops wordmark', async () => {
    await send()
    const { html } = lastSent()
    if (personal) expect(html).not.toContain('>answerLoops</p>')
    else expect(html).toContain('>answerLoops</p>')
  })

  it('escapes anything a person typed in the HTML part', async () => {
    await send()
    expect(lastSent().html).not.toContain('<b>Ada</b>')
  })
})

describe('who gets the workspace notifications', () => {
  it('sends ticket and mailbox notices to owners and admins only', async () => {
    const { notifyAdminsOauthDisconnected } = await import('@/lib/email/send')
    await notifyAdminsOauthDisconnected(7, 'gmail')
    expect(lastSent().to).toEqual(['owner@acme.test'])
  })

  it('reports the trial notice as not sent when the provider refuses it, so the sweep retries', async () => {
    h.send.mockResolvedValue({ data: null, error: { name: 'validation_error', message: 'nope' } })
    const { sendTrialEndingEmail } = await import('@/lib/email/send')
    const sent = await sendTrialEndingEmail('new@acme.test', null, {
      kind: '1d',
      endsAt: new Date('2026-12-10T00:00:00Z'),
      checkoutUrl: 'https://app.test/checkout',
    })
    expect(sent).toBe(false)
  })
})
