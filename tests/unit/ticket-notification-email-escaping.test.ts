import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { Ticket } from '@/types'

/**
 * Ticket notification emails quote text that came from community members and
 * staff. These call the real senders against a mocked provider and check that
 * the text arrives as text, not markup.
 */

const send = vi.fn()

vi.mock('resend', () => ({
  Resend: class {
    emails = { send }
  },
}))
vi.mock('@/lib/db/queries/members', () => ({
  getOrgMembers: vi.fn(async () => [{ email: 'owner@example.com', role: 'owner' }]),
}))
vi.mock('@/lib/mock-mode', () => ({ MOCK_EXTERNALS: false }))

const MARKUP = '<img src=x onerror="alert(1)"><a href="https://evil.example">click</a> & \'quote\''
const ESCAPED = '&lt;img src=x onerror=&quot;alert(1)&quot;&gt;&lt;a href=&quot;https://evil.example&quot;&gt;click&lt;/a&gt; &amp; &#39;quote&#39;'

const ORIGINAL_KEY = process.env.RESEND_API_KEY

function ticket(overrides: Partial<Ticket> = {}): Ticket {
  return {
    org_ticket_number: 7,
    priority: 'high',
    content: 'Fallback content',
    ai_summary: MARKUP,
    source_author_name: MARKUP,
    resolution_notes: MARKUP,
    ...overrides,
  } as Ticket
}

async function sentHtml(): Promise<string> {
  expect(send).toHaveBeenCalledTimes(1)
  return send.mock.calls[0][0].html as string
}

beforeEach(() => {
  send.mockReset()
  send.mockResolvedValue({ data: { id: 'email_1' }, error: null })
  process.env.RESEND_API_KEY = 'test-key'
  vi.resetModules()
})

afterEach(() => {
  if (ORIGINAL_KEY === undefined) delete process.env.RESEND_API_KEY
  else process.env.RESEND_API_KEY = ORIGINAL_KEY
})

describe('sendNewTicketEmail', () => {
  it('keeps the subject on one line', async () => {
    const { sendNewTicketEmail } = await import('@/lib/email/send')
    await sendNewTicketEmail(ticket({ ai_summary: 'Login fails\r\nafter reset' }), 1)
    expect(send).toHaveBeenCalledTimes(1)
    expect(send.mock.calls[0][0].subject).toBe('[HIGH] New ticket #7: Login fails after reset')
  })

  it('escapes the author name and summary', async () => {
    const { sendNewTicketEmail } = await import('@/lib/email/send')
    await sendNewTicketEmail(ticket(), 1)
    const html = await sentHtml()
    expect(html).not.toContain('<img')
    expect(html).not.toContain('evil.example">')
    expect(html).toContain(`<strong>From:</strong> ${ESCAPED}`)
    expect(html).toContain(`<strong>Summary:</strong> ${ESCAPED}`)
  })

  it('escapes the ticket content when there is no summary yet', async () => {
    const { sendNewTicketEmail } = await import('@/lib/email/send')
    await sendNewTicketEmail(ticket({ ai_summary: null, content: '<b>bold</b> question' }), 1)
    const html = await sentHtml()
    expect(html).toContain('<strong>Summary:</strong> &lt;b&gt;bold&lt;/b&gt; question')
  })

  it('keeps plain text unchanged', async () => {
    const { sendNewTicketEmail } = await import('@/lib/email/send')
    await sendNewTicketEmail(ticket({ ai_summary: 'Login fails on mobile', source_author_name: 'Sam Lee' }), 1)
    const html = await sentHtml()
    expect(html).toContain('<strong>From:</strong> Sam Lee')
    expect(html).toContain('<strong>Summary:</strong> Login fails on mobile')
  })
})

describe('sendTicketResolvedEmail', () => {
  it('escapes the resolver name, summary and resolution notes', async () => {
    const { sendTicketResolvedEmail } = await import('@/lib/email/send')
    await sendTicketResolvedEmail(ticket(), MARKUP, 1)
    const html = await sentHtml()
    expect(html).not.toContain('<img')
    expect(html).toContain(`<strong>Resolved by:</strong> ${ESCAPED}`)
    expect(html).toContain(`<strong>Summary:</strong> ${ESCAPED}`)
    expect(html).toContain(`<strong>Notes:</strong> ${ESCAPED}`)
  })
})

describe('sendWelcomeEmail', () => {
  it('escapes the first name in the greeting', async () => {
    const { sendWelcomeEmail } = await import('@/lib/email/send')
    await sendWelcomeEmail('new@example.com', '<b>Ana</b> Lopez')
    const html = await sentHtml()
    expect(html).not.toContain('<b>Ana</b>')
    expect(html).toContain('Welcome, &lt;b&gt;Ana&lt;/b&gt;.')
  })
})
