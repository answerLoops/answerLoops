import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// sendSystemEmail is the one way answerLoops sends its own mail. It sends an
// HTML part and a matching text part, reports whether the provider accepted
// it, and never throws or logs the email's content.

const h = vi.hoisted(() => ({
  send: vi.fn(),
  mock: { value: false },
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

vi.mock('resend', () => ({
  Resend: class {
    emails = { send: h.send }
  },
}))
vi.mock('@/lib/mock-mode', () => ({
  get MOCK_EXTERNALS() {
    return h.mock.value
  },
}))
vi.mock('@/lib/logger', () => ({ logger: h.logger }))

const ORIGINAL_ENV = { ...process.env }
const SECRET_BODY = 'the private body text'

const email = (overrides: Record<string, unknown> = {}) => ({
  label: 'test',
  to: 'owner@acme.test',
  subject: 'Hello',
  blocks: [{ type: 'paragraph' as const, content: SECRET_BODY }],
  ...overrides,
})

beforeEach(() => {
  vi.clearAllMocks()
  h.mock.value = false
  process.env.RESEND_API_KEY = '<resend-api-key>'
  delete process.env.RESEND_FROM
  h.send.mockResolvedValue({ data: { id: 'id-1' }, error: null })
})

afterEach(() => {
  process.env = { ...ORIGINAL_ENV }
})

const load = () => import('@/lib/email/system')

describe('sendSystemEmail', () => {
  it('sends both an HTML and a plain-text part and reports success', async () => {
    const { sendSystemEmail } = await load()
    expect(await sendSystemEmail(email())).toBe(true)
    const msg = h.send.mock.calls[0][0]
    expect(msg.to).toEqual(['owner@acme.test'])
    expect(msg.html).toContain(SECRET_BODY)
    expect(msg.text).toContain(SECRET_BODY)
    expect(msg).not.toHaveProperty('replyTo')
    expect(msg).not.toHaveProperty('headers')
  })

  it('sends from RESEND_FROM, then the default, unless the caller names a sender', async () => {
    const { sendSystemEmail, DEFAULT_SYSTEM_FROM } = await load()
    await sendSystemEmail(email())
    expect(h.send.mock.calls[0][0].from).toBe(DEFAULT_SYSTEM_FROM)
    process.env.RESEND_FROM = 'alerts@acme.test'
    await sendSystemEmail(email())
    expect(h.send.mock.calls[1][0].from).toBe('alerts@acme.test')
    await sendSystemEmail(email({ from: 'Nathan <nathan@acme.test>' }))
    expect(h.send.mock.calls[2][0].from).toBe('Nathan <nathan@acme.test>')
  })

  it('passes Reply-To and extra headers through when given', async () => {
    const { sendSystemEmail } = await load()
    await sendSystemEmail(email({ replyTo: 'support@acme.test', headers: { 'X-Test': '1' } }))
    expect(h.send.mock.calls[0][0]).toMatchObject({ replyTo: 'support@acme.test', headers: { 'X-Test': '1' } })
  })

  it('keeps the subject on one line', async () => {
    const { sendSystemEmail } = await load()
    await sendSystemEmail(email({ subject: 'Hello\r\nBcc: someone@else.test' }))
    expect(h.send.mock.calls[0][0].subject).not.toMatch(/[\r\n]/)
  })

  it('reports a refusal from the provider as not sent, logging the error but not the content', async () => {
    h.send.mockResolvedValue({ data: null, error: { name: 'validation_error', message: 'domain not verified' } })
    const { sendSystemEmail } = await load()
    expect(await sendSystemEmail(email({ logContext: { orgId: 7 } }))).toBe(false)
    expect(h.logger.error).toHaveBeenCalledWith(
      'test email was not accepted',
      expect.objectContaining({ orgId: 7, providerError: 'validation_error', providerMessage: 'domain not verified' })
    )
    expect(JSON.stringify(h.logger.error.mock.calls)).not.toContain(SECRET_BODY)
  })

  it('never throws when the provider throws', async () => {
    h.send.mockRejectedValue(new Error('network down'))
    const { sendSystemEmail } = await load()
    await expect(sendSystemEmail(email())).resolves.toBe(false)
    expect(h.logger.error).toHaveBeenCalledWith('test email failed', expect.objectContaining({ error: 'network down' }))
  })

  it('sends nothing without an API key, warning only when asked to', async () => {
    delete process.env.RESEND_API_KEY
    const { sendSystemEmail } = await load()
    expect(await sendSystemEmail(email())).toBe(false)
    expect(h.logger.warn).not.toHaveBeenCalled()
    expect(await sendSystemEmail(email({ warnWhenSkipped: true }))).toBe(false)
    expect(h.logger.warn).toHaveBeenCalledWith('test email skipped: RESEND_API_KEY is not set', { module: 'email/system' })
    expect(h.send).not.toHaveBeenCalled()
  })

  it('sends nothing, and stays quiet, in mock mode', async () => {
    h.mock.value = true
    const { sendSystemEmail, systemEmailConfigured } = await load()
    expect(systemEmailConfigured()).toBe(false)
    expect(await sendSystemEmail(email({ warnWhenSkipped: true }))).toBe(false)
    expect(h.send).not.toHaveBeenCalled()
    expect(h.logger.warn).not.toHaveBeenCalled()
  })

  it('sends nothing when there is nobody to send to', async () => {
    const { sendSystemEmail } = await load()
    expect(await sendSystemEmail(email({ to: [] }))).toBe(false)
    expect(await sendSystemEmail(email({ to: '' }))).toBe(false)
    expect(h.send).not.toHaveBeenCalled()
  })
})
