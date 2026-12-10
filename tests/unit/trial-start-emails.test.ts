import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// A trial starting is not always a signup. An account from before the
// card-free trial starts its one trial on its next sign-in, and the mail it
// triggers must say so: the operator alert must not report a workspace as
// created, and the welcome must not thank the person for signing up.

const h = vi.hoisted(() => ({
  send: vi.fn(),
  startTrial: vi.fn(),
  alert: vi.fn(),
  welcome: vi.fn(),
  orgRows: [] as { createdAt: string }[],
}))

vi.mock('resend', () => ({
  Resend: class {
    emails = { send: h.send }
  },
}))
vi.mock('@/lib/mock-mode', () => ({ MOCK_EXTERNALS: false }))
vi.mock('@/lib/db/queries/members', () => ({ getOrgMembers: vi.fn(async () => []) }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))

const ORIGINAL_ENV = { ...process.env }

beforeEach(() => {
  vi.resetModules()
  h.send.mockReset().mockResolvedValue({ data: { id: 'id-1' }, error: null })
  process.env.RESEND_API_KEY = '<resend-api-key>'
  process.env.APP_URL = 'https://app.test'
  process.env.SIGNUP_ALERT_EMAIL = 'ops@acme.test'
})

afterEach(() => {
  process.env = { ...ORIGINAL_ENV }
  vi.doUnmock('@/lib/billing/trial')
  vi.doUnmock('@/lib/email/send')
  vi.doUnmock('@/lib/db/drizzle')
})

const lastSent = () => h.send.mock.calls.at(-1)![0] as { subject: string; html: string; text: string }

describe('the operator alert', () => {
  it('reports a new signup as a created workspace', async () => {
    const { sendSignupAlertEmail } = await import('@/lib/email/send')
    await sendSignupAlertEmail({ email: 'new@acme.test', name: 'Ada', orgId: 3 })
    const mail = lastSent()
    expect(mail.subject).toBe('New signup: new@acme.test')
    expect(mail.text).toContain('created workspace #3')
  })

  it('reports a trial on an existing workspace as exactly that, with when it was created', async () => {
    const { sendSignupAlertEmail } = await import('@/lib/email/send')
    await sendSignupAlertEmail({ email: 'old@acme.test', name: 'Ada', orgId: 2, existingWorkspaceCreatedAt: '2026-08-23 22:26:23.46812+00' })
    const mail = lastSent()
    expect(mail.subject).toBe('Trial started: old@acme.test')
    expect(mail.text).toContain('started the free trial on workspace #2, which already existed (created Aug 23, 2026)')
    expect(mail.text).toContain('No new account or workspace was created.')
    expect(mail.subject).not.toMatch(/signup/i)
    expect(mail.text).not.toContain('created workspace #2')
  })

  it('still says the workspace already existed when its creation date is unknown', async () => {
    const { sendSignupAlertEmail } = await import('@/lib/email/send')
    await sendSignupAlertEmail({ email: 'old@acme.test', name: null, orgId: 2, existingWorkspaceCreatedAt: null })
    const mail = lastSent()
    expect(mail.subject).toBe('Trial started: old@acme.test')
    expect(mail.text).toContain('workspace #2, which already existed.')
  })
})

describe('the welcome email', () => {
  it('thanks a new account for signing up', async () => {
    const { sendWelcomeEmail } = await import('@/lib/email/send')
    await sendWelcomeEmail('new@acme.test', 'Ada Lovelace')
    const mail = lastSent()
    expect(mail.text).toContain('Welcome, Ada.')
    expect(mail.text).toContain('Thanks for signing up.')
    expect(mail.text).toContain('because you created an answerLoops workspace')
  })

  it('welcomes an existing account back without claiming it just signed up', async () => {
    const { sendWelcomeEmail } = await import('@/lib/email/send')
    await sendWelcomeEmail('old@acme.test', 'Ada Lovelace', { returning: true })
    const mail = lastSent()
    expect(mail.text).toContain('Welcome back, Ada.')
    expect(mail.text).toContain('Your 14-day trial has started in your existing answerLoops workspace')
    expect(mail.text).not.toContain('Thanks for signing up')
    expect(mail.text).not.toContain('because you created an answerLoops workspace')
  })
})

describe('beginTrial picks the mail from why the trial started', () => {
  async function load() {
    vi.doMock('@/lib/billing/trial', () => ({ startTrial: h.startTrial }))
    vi.doMock('@/lib/email/send', () => ({ sendSignupAlertEmail: h.alert, sendWelcomeEmail: h.welcome }))
    vi.doMock('@/lib/db/drizzle', () => ({
      getDb: () => ({ select: () => ({ from: () => ({ where: () => ({ limit: async () => h.orgRows }) }) }) }),
    }))
    return import('@/lib/auth/signup')
  }
  const base = { userId: 5, orgId: 2, email: 'old@acme.test', name: 'Ada', providerAccountId: 'g-sub' }

  beforeEach(() => {
    h.startTrial.mockReset().mockResolvedValue({ status: 'started', endsAt: new Date() })
    h.alert.mockReset().mockResolvedValue(undefined)
    h.welcome.mockReset().mockResolvedValue(undefined)
    h.orgRows = [{ createdAt: '2026-08-23 22:26:23.46812+00' }]
  })

  it('sends the existing-workspace alert and the welcome-back for an existing account', async () => {
    const { beginTrial } = await load()
    await beginTrial({ ...base, trigger: 'existing-account' })
    expect(h.alert).toHaveBeenCalledWith({ email: 'old@acme.test', name: 'Ada', orgId: 2, existingWorkspaceCreatedAt: '2026-08-23 22:26:23.46812+00' })
    expect(h.welcome).toHaveBeenCalledWith('old@acme.test', 'Ada', { returning: true })
  })

  it('sends the new-signup alert and the plain welcome for a new account', async () => {
    const { beginTrial } = await load()
    await beginTrial({ ...base, trigger: 'new-account' })
    expect(h.alert).toHaveBeenCalledWith({ email: 'old@acme.test', name: 'Ada', orgId: 2 })
    expect(h.welcome).toHaveBeenCalledWith('old@acme.test', 'Ada')
  })

  it('sends nothing when the ledger refuses the trial', async () => {
    h.startTrial.mockResolvedValue({ status: 'already-used' })
    const { beginTrial } = await load()
    await beginTrial({ ...base, trigger: 'existing-account' })
    expect(h.alert).not.toHaveBeenCalled()
    expect(h.welcome).not.toHaveBeenCalled()
  })
})
