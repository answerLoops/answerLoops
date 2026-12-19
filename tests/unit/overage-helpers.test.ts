import { afterEach, describe, expect, it, vi } from 'vitest'
import { PLANS } from '@/lib/billing/plans'
import {
  budgetThresholdsReached,
  capWarningThreshold,
  effectiveBudgetCents,
  formatPeriod,
  overageAllows,
  trialReplyAllowance,
  type OverageSettings,
} from '@/lib/billing/overage'

const withCard = (budgetCents: number | null, stopAtBudget: boolean): OverageSettings => ({
  budgetCents,
  stopAtBudget,
  hasPaymentMethod: true,
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('overageAllows', () => {
  it('allows exactly 1,000 overage replies on a $50 budget with the stop on', () => {
    const s = withCard(5000, true)
    expect(overageAllows(PLANS.pro, s, 3999)).toBe(true)
    expect(overageAllows(PLANS.pro, s, 4000)).toBe(false)
  })

  it('treats a $0 budget with the stop on as a cap at the included allowance', () => {
    const s = withCard(0, true)
    expect(overageAllows(PLANS.pro, s, 2999)).toBe(true)
    expect(overageAllows(PLANS.pro, s, 3000)).toBe(false)
  })

  it('never stops when the stop is off, whatever the budget', () => {
    expect(overageAllows(PLANS.pro, withCard(5000, false), 1_000_000)).toBe(true)
    expect(overageAllows(PLANS.pro, withCard(null, false), 1_000_000)).toBe(true)
  })

  it('stops a Pro org with no card at the included allowance', () => {
    const s: OverageSettings = { budgetCents: null, stopAtBudget: false, hasPaymentMethod: false }
    expect(overageAllows(PLANS.pro, s, 2999)).toBe(true)
    expect(overageAllows(PLANS.pro, s, 3000)).toBe(false)
  })

  it('does not apply to hard-cap or unlimited plans', () => {
    const noCard: OverageSettings = { budgetCents: 0, stopAtBudget: true, hasPaymentMethod: false }
    expect(overageAllows(PLANS.standard, noCard, 10_000)).toBe(true)
    expect(overageAllows(PLANS.enterprise, noCard, 10_000)).toBe(true)
  })
})

describe('effectiveBudgetCents', () => {
  it('is zero without a card, the budget with the stop on, and none otherwise', () => {
    expect(effectiveBudgetCents(PLANS.pro, { budgetCents: 9000, stopAtBudget: true, hasPaymentMethod: false })).toBe(0)
    expect(effectiveBudgetCents(PLANS.pro, withCard(9000, true))).toBe(9000)
    expect(effectiveBudgetCents(PLANS.pro, withCard(9000, false))).toBeNull()
    expect(effectiveBudgetCents(PLANS.standard, withCard(9000, true))).toBeNull()
  })
})

describe('budgetThresholdsReached', () => {
  it('lists every threshold at or below the cost', () => {
    expect(budgetThresholdsReached(3749, 5000)).toEqual([])
    expect(budgetThresholdsReached(3750, 5000)).toEqual(['budget_75'])
    expect(budgetThresholdsReached(4500, 5000)).toEqual(['budget_75', 'budget_90'])
    expect(budgetThresholdsReached(5000, 5000)).toEqual(['budget_75', 'budget_90', 'budget_100'])
  })

  it('treats a $0 budget as reached once anything is spent', () => {
    expect(budgetThresholdsReached(0, 0)).toEqual([])
    expect(budgetThresholdsReached(500, 0)).toEqual(['budget_100'])
  })
})

describe('trialReplyAllowance', () => {
  it('has no allowance when the setting is missing or invalid', () => {
    vi.stubEnv('TRIAL_AI_REPLY_LIMIT', '')
    expect(trialReplyAllowance(null)).toBeNull()
    vi.stubEnv('TRIAL_AI_REPLY_LIMIT', 'abc')
    expect(trialReplyAllowance(null)).toBeNull()
    vi.stubEnv('TRIAL_AI_REPLY_LIMIT', '0')
    expect(trialReplyAllowance(null)).toBeNull()
    vi.stubEnv('TRIAL_AI_REPLY_LIMIT', '12.5')
    expect(trialReplyAllowance(null)).toBeNull()
  })

  it('reads the setting, and an org override wins', () => {
    vi.stubEnv('TRIAL_AI_REPLY_LIMIT', '4321')
    expect(trialReplyAllowance(null)).toBe(4321)
    expect(trialReplyAllowance(8000)).toBe(8000)
  })
})

describe('capWarningThreshold', () => {
  it('is 90% of the cap, rounded up', () => {
    expect(capWarningThreshold(3000)).toBe(2700)
    expect(capWarningThreshold(8001)).toBe(7201)
  })
})

describe('formatPeriod', () => {
  it('uses the UTC month', () => {
    vi.stubEnv('TZ', 'Pacific/Kiritimati')
    expect(formatPeriod(new Date('2026-11-30T23:59:59Z'))).toBe('2026-11')
    expect(formatPeriod(new Date('2026-01-01T00:00:00Z'))).toBe('2026-01')
  })
})
