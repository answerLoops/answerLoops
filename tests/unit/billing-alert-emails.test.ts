import { beforeEach, describe, expect, it, vi } from 'vitest'

// The overage budget alert and the reply-cap warning emails: who they go to,
// and what they say. Neither may explain why a cap exists.

const h = vi.hoisted(() => ({
  sendSystemEmail: vi.fn(),
  getOrgMembers: vi.fn(),
  getOrg: vi.fn(),
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}))

vi.mock('@/lib/email/system', () => ({ sendSystemEmail: h.sendSystemEmail, systemEmailConfigured: () => true }))
vi.mock('@/lib/db/queries/members', () => ({ getOrgMembers: h.getOrgMembers }))
vi.mock('@/lib/db/queries/orgs', () => ({ getOrg: h.getOrg }))
vi.mock('@/lib/logger', () => ({ logger: h.logger }))

import { sendBudgetAlertEmail, sendCapApproachingEmail } from '@/lib/email/send'

type Sent = { to: string | string[]; subject: string; replyTo?: string; blocks: unknown[] }
const sent = (): Sent[] => h.sendSystemEmail.mock.calls.map((c) => c[0] as Sent)
const text = (e: Sent) => JSON.stringify(e.blocks) + ' ' + e.subject

beforeEach(() => {
  vi.clearAllMocks()
  vi.unstubAllEnvs()
  h.sendSystemEmail.mockResolvedValue(true)
  h.getOrgMembers.mockResolvedValue([
    { email: 'owner@example.com', role: 'owner' },
    { email: 'admin@example.com', role: 'admin' },
    { email: 'agent@example.com', role: 'agent' },
  ])
  h.getOrg.mockResolvedValue({ id: 7, name: 'Example Co' })
})

describe('sendBudgetAlertEmail', () => {
  it('emails owners and admins with the spend against the budget', async () => {
    expect(await sendBudgetAlertEmail(7, { kind: 'budget_90', spentCents: 4500, budgetCents: 5000, stopped: false })).toBe(true)
    const [mail] = sent()
    expect(mail.to).toEqual(['owner@example.com', 'admin@example.com'])
    expect(mail.subject).toContain('90%')
    expect(text(mail)).toContain('$45.00')
    expect(text(mail)).toContain('$50.00')
    expect(text(mail)).toContain('/billing')
  })

  it('says replies are paused when the stop reached the budget', async () => {
    await sendBudgetAlertEmail(7, { kind: 'budget_100', spentCents: 5000, budgetCents: 5000, stopped: true })
    expect(text(sent()[0])).toMatch(/paused/i)
  })

  it('says replies continue when the stop is off', async () => {
    await sendBudgetAlertEmail(7, { kind: 'budget_100', spentCents: 5500, budgetCents: 5000, stopped: false })
    expect(text(sent()[0])).not.toMatch(/paused/i)
    expect(text(sent()[0])).toMatch(/keep answering|continue/i)
  })
})

describe('sendCapApproachingEmail', () => {
  it('staff copy goes to TRIAL_LIMIT_ALERT_EMAIL', async () => {
    vi.stubEnv('TRIAL_LIMIT_ALERT_EMAIL', 'team@example.com')
    await sendCapApproachingEmail(7, { used: 2700, limit: 3000, variant: 'trial' })
    const mails = sent()
    expect(mails).toHaveLength(2)
    expect(mails[0].to).toEqual(['owner@example.com', 'admin@example.com'])
    expect(mails[1].to).toBe('team@example.com')
    expect(text(mails[1])).toContain('Example Co')
    expect(text(mails[1])).toContain('7')
  })

  it('missing staff address still emails owners', async () => {
    expect(await sendCapApproachingEmail(7, { used: 2700, limit: 3000, variant: 'trial' })).toBe(true)
    expect(sent()).toHaveLength(1)
    expect(h.logger.warn).toHaveBeenCalled()
  })

  it('trial variant invites a reply for more and can be answered', async () => {
    await sendCapApproachingEmail(7, { used: 2700, limit: 3000, variant: 'trial' })
    const mail = sent()[0]
    expect(text(mail)).toMatch(/reply to this email if you need more/i)
    expect(mail.replyTo).toBe('support@answerloops.com')
  })

  it('no-card variant asks for a card with a Billing link', async () => {
    await sendCapApproachingEmail(7, { used: 2700, limit: 3000, variant: 'no_card' })
    const mail = sent()[0]
    expect(text(mail)).toMatch(/add a card to keep answering past it/i)
    expect(text(mail)).toContain('/billing')
  })

  it('email text contains no reason for the cap', async () => {
    vi.stubEnv('TRIAL_LIMIT_ALERT_EMAIL', 'team@example.com')
    await sendCapApproachingEmail(7, { used: 2700, limit: 3000, variant: 'trial' })
    await sendCapApproachingEmail(7, { used: 2700, limit: 3000, variant: 'no_card' })
    await sendBudgetAlertEmail(7, { kind: 'budget_100', spentCents: 5000, budgetCents: 5000, stopped: true })
    for (const mail of sent()) {
      expect(text(mail)).not.toMatch(/abuse|attack|fraud|protect|bill shock|safeguard/i)
    }
  })
})
