import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

/**
 * Emails that quote text a person typed. These call the real senders against
 * a mocked provider and check that the text arrives as text, not markup.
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

const ORIGINAL_KEY = process.env.RESEND_API_KEY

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

describe('sendWelcomeEmail', () => {
  it('escapes the first name in the greeting', async () => {
    const { sendWelcomeEmail } = await import('@/lib/email/send')
    await sendWelcomeEmail('new@example.com', '<b>Ana</b> Lopez')
    const html = await sentHtml()
    expect(html).not.toContain('<b>Ana</b>')
    expect(html).toContain('Welcome, &lt;b&gt;Ana&lt;/b&gt;.')
  })
})
