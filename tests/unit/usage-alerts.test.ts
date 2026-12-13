import { beforeEach, describe, expect, it, vi } from 'vitest'

// checkUsageAlerts: which alerts fire for a usage level, and that each fires
// once per threshold per basis. claimBillingAlert is faked with an in-memory
// set standing in for the billing_alerts unique key.

const h = vi.hoisted(() => ({
  claimed: new Set<string>(),
  getSubscription: vi.fn(),
  getOverageSettings: vi.fn(),
  getMonthlyDeflections: vi.fn(),
  createNotification: vi.fn(),
  sendBudgetAlertEmail: vi.fn(),
  sendCapApproachingEmail: vi.fn(),
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}))

vi.mock('@/lib/db/queries/billing', () => ({ getSubscription: h.getSubscription }))
vi.mock('@/lib/db/queries/overage-settings', () => ({ getOverageSettings: h.getOverageSettings }))
vi.mock('@/lib/billing/usage', () => ({ getMonthlyDeflections: h.getMonthlyDeflections }))
vi.mock('@/lib/db/drizzle', () => ({ getDb: () => ({}) }))
vi.mock('@/lib/db/queries/billing-alerts', () => ({
  claimBillingAlert: vi.fn(async (orgId: number, scope: string, kind: string, basis: number) => {
    const key = `${orgId}|${scope}|${kind}|${basis}`
    if (h.claimed.has(key)) return false
    h.claimed.add(key)
    return true
  }),
}))
vi.mock('@/lib/db/queries/notifications', () => ({ createNotification: h.createNotification }))
vi.mock('@/lib/email/send', () => ({
  sendBudgetAlertEmail: h.sendBudgetAlertEmail,
  sendCapApproachingEmail: h.sendCapApproachingEmail,
}))
vi.mock('@/lib/logger', () => ({ logger: h.logger }))

import { checkUsageAlerts } from '@/lib/billing/usage-alerts'

const pro = { planId: 'pro', status: 'active', stripeSubscriptionId: 'sub_1', currentPeriodStart: null, paidStartedAt: null, hasPaymentMethod: true }
const trial = { planId: 'enterprise', status: 'trialing', stripeSubscriptionId: null, currentPeriodStart: '2026-12-02T00:00:00.000Z', paidStartedAt: null, hasPaymentMethod: false }

function settings(s: Partial<{ budgetCents: number | null; stopAtBudget: boolean; hasPaymentMethod: boolean; trialAllowanceOverride: number | null }>) {
  h.getOverageSettings.mockResolvedValue({ budgetCents: null, stopAtBudget: false, hasPaymentMethod: true, trialAllowanceOverride: null, ...s })
}

async function at(deflections: number) {
  h.getMonthlyDeflections.mockResolvedValue(deflections)
  await checkUsageAlerts(7)
}

const budgetKinds = () => h.sendBudgetAlertEmail.mock.calls.map((c) => c[1].kind)

beforeEach(() => {
  vi.clearAllMocks()
  vi.unstubAllEnvs()
  vi.useFakeTimers({ now: new Date('2026-12-15T12:00:00Z'), toFake: ['Date'] })
  vi.stubEnv('DEPLOYMENT_MODE', 'cloud')
  vi.stubEnv('STRIPE_SECRET_KEY', 'stripe-key-for-tests')
  vi.stubEnv('TRIAL_AI_REPLY_LIMIT', '4321')
  h.claimed.clear()
  h.getSubscription.mockResolvedValue(pro)
  h.createNotification.mockResolvedValue(undefined)
  h.sendBudgetAlertEmail.mockResolvedValue(true)
  h.sendCapApproachingEmail.mockResolvedValue(true)
  settings({})
})

describe('budget alerts', () => {
  it('fires 75 then 90 then 100 once each', async () => {
    settings({ budgetCents: 5000, stopAtBudget: true })
    await at(3700) // $35: under 75%
    expect(budgetKinds()).toEqual([])
    await at(3701) // $40: 80%
    await at(3750)
    expect(budgetKinds()).toEqual(['budget_75'])
    await at(3801) // $45: 90%
    await at(3802)
    expect(budgetKinds()).toEqual(['budget_75', 'budget_90'])
    await at(3901) // $50: 100%
    await at(3999)
    expect(budgetKinds()).toEqual(['budget_75', 'budget_90', 'budget_100'])
    const last = h.sendBudgetAlertEmail.mock.calls[2][1]
    expect(last).toMatchObject({ spentCents: 5000, budgetCents: 5000, stopped: true })
    expect(h.createNotification).toHaveBeenCalledTimes(3)
  })

  it('sends only the highest newly reached threshold when usage jumps', async () => {
    settings({ budgetCents: 5000, stopAtBudget: false })
    await at(3950)
    expect(budgetKinds()).toEqual(['budget_100'])
    expect(h.sendBudgetAlertEmail.mock.calls[0][1].stopped).toBe(false)
    // The lower thresholds are claimed too, so they never arrive late.
    await at(3951)
    expect(budgetKinds()).toEqual(['budget_100'])
  })

  it('budget change re-arms thresholds', async () => {
    settings({ budgetCents: 5000, stopAtBudget: true })
    await at(3801)
    expect(budgetKinds()).toEqual(['budget_90'])
    settings({ budgetCents: 10000, stopAtBudget: true })
    await at(3801) // $45 of $100: under 75%
    expect(budgetKinds()).toEqual(['budget_90'])
    await at(4401) // $75 of $100
    expect(budgetKinds()).toEqual(['budget_90', 'budget_75'])
  })

  it.each([
    [5200, 4000, 'the largest whole-block spend under the budget'],
    [300, 3000, 'a budget smaller than one block'],
    [0, 3000, 'a zero budget'],
  ])('with the stop on, a budget of %s cents sends the full-budget alert at %s replies (%s)', async (budgetCents, used) => {
    settings({ budgetCents, stopAtBudget: true })
    await at(used - 1)
    expect(budgetKinds()).not.toContain('budget_100')
    await at(used)
    expect(budgetKinds()).toContain('budget_100')
    const sent = h.sendBudgetAlertEmail.mock.calls.at(-1)![1]
    expect(sent).toMatchObject({ kind: 'budget_100', budgetCents, stopped: true })
  })

  it('with the stop off, 100% still means spend reached the budget', async () => {
    settings({ budgetCents: 5200, stopAtBudget: false })
    await at(4000) // $50 of $52, and the next reply would pass it
    expect(budgetKinds()).not.toContain('budget_100')
  })

  it('no budget set sends nothing', async () => {
    settings({ budgetCents: null })
    await at(9000)
    expect(h.sendBudgetAlertEmail).not.toHaveBeenCalled()
    expect(h.sendCapApproachingEmail).not.toHaveBeenCalled()
    expect(h.createNotification).not.toHaveBeenCalled()
  })

  it('a new month alerts again', async () => {
    settings({ budgetCents: 5000, stopAtBudget: true })
    await at(3901)
    vi.setSystemTime(new Date('2027-01-20T12:00:00Z'))
    await at(3901)
    expect(budgetKinds()).toEqual(['budget_100', 'budget_100'])
  })
})

describe('reply cap warnings', () => {
  it('no-card pro cap fires at 2,700 once per month', async () => {
    settings({ hasPaymentMethod: false, budgetCents: 5000, stopAtBudget: true })
    await at(2699)
    expect(h.sendCapApproachingEmail).not.toHaveBeenCalled()
    await at(2700)
    await at(2950)
    expect(h.sendCapApproachingEmail).toHaveBeenCalledTimes(1)
    expect(h.sendCapApproachingEmail).toHaveBeenCalledWith(7, { used: 2700, limit: 3000, variant: 'no_card' })
    // No card: no budget alerts, whatever budget is stored.
    expect(h.sendBudgetAlertEmail).not.toHaveBeenCalled()
  })

  it('trial cap fires at 90% of override', async () => {
    h.getSubscription.mockResolvedValue(trial)
    settings({ trialAllowanceOverride: 8000 })
    await at(7199)
    expect(h.sendCapApproachingEmail).not.toHaveBeenCalled()
    await at(7200)
    await at(7300)
    expect(h.sendCapApproachingEmail).toHaveBeenCalledTimes(1)
    expect(h.sendCapApproachingEmail).toHaveBeenCalledWith(7, { used: 7200, limit: 8000, variant: 'trial' })
  })

  it('the trial bell notification, which the browser shows, carries no reply counts', async () => {
    h.getSubscription.mockResolvedValue(trial)
    settings({ trialAllowanceOverride: 8000 })
    await at(7200)
    expect(h.createNotification).toHaveBeenCalledTimes(1)
    const [type, text] = h.createNotification.mock.calls[0] as unknown as [string, string]
    expect(type).toBe('billing_alert')
    expect(text).not.toMatch(/\d/)
  })

  it('trial with no configured allowance sends nothing', async () => {
    vi.stubEnv('TRIAL_AI_REPLY_LIMIT', '')
    h.getSubscription.mockResolvedValue(trial)
    await at(5000)
    expect(h.sendCapApproachingEmail).not.toHaveBeenCalled()
  })
})

describe('the bell and failures', () => {
  it('bell notification has type billing_alert and null ticket', async () => {
    settings({ budgetCents: 5000, stopAtBudget: true })
    await at(3901)
    expect(h.createNotification).toHaveBeenCalledWith('billing_alert', expect.stringContaining('$50'), null, 7)
  })

  it('alert failure never throws into the caller', async () => {
    settings({ budgetCents: 5000, stopAtBudget: true })
    h.sendBudgetAlertEmail.mockRejectedValue(new Error('mail down'))
    h.createNotification.mockRejectedValue(new Error('db down'))
    await expect(at(3901)).resolves.toBeUndefined()
    h.getSubscription.mockRejectedValue(new Error('db down'))
    await expect(at(3901)).resolves.toBeUndefined()
    expect(h.logger.error).toHaveBeenCalled()
  })

  it('does nothing on self-hosted', async () => {
    vi.stubEnv('DEPLOYMENT_MODE', 'self-hosted')
    settings({ budgetCents: 5000, stopAtBudget: true })
    await at(3901)
    expect(h.getSubscription).not.toHaveBeenCalled()
  })
})
