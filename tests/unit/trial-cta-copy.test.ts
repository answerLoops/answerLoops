import { describe, it, expect } from 'vitest'
import { annualMonthlyPrice, PLANS, TRIAL_DAYS } from '@/lib/billing/plans'
import { TRIAL_CTA_NOTE, STARTING_MONTHLY_PRICE, INCLUDED_AI_SUMMARY } from '@/lib/marketing/plan-summary'

// Numbers in this copy come from lib/billing/plans.ts, never retyped, so the
// marketing copy cannot drift from what the product charges and allows.

describe('plan summary copy', () => {
  it('shows the trial length, correct annual starting price, and no-card promise', () => {
    expect(TRIAL_CTA_NOTE).toContain(`${TRIAL_DAYS} days`)
    expect(TRIAL_CTA_NOTE).toMatch(/no card required/i)
    const annual = `$${annualMonthlyPrice(PLANS.standard) / 100}/mo`
    expect(TRIAL_CTA_NOTE).toContain(`Then from ${annual} (billed annually)`)
    expect(STARTING_MONTHLY_PRICE).toBe(`$${PLANS.standard.priceMonthly / 100}`)
  })

  it('says included AI usage is separate from the plan allowance and scales with the plan', () => {
    expect(INCLUDED_AI_SUMMARY).toMatch(/separately from this usage/i)
    expect(INCLUDED_AI_SUMMARY).toMatch(/higher plans include more/i)
    expect(INCLUDED_AI_SUMMARY).toContain(`roughly ${PLANS.standard.deflectionsPerMonth!.toLocaleString('en-US')} a month`)
  })

  it('does not promise any figure for Pro or Enterprise included AI, which have no measured number', () => {
    expect(INCLUDED_AI_SUMMARY).not.toContain(String(PLANS.pro.deflectionsPerMonth!.toLocaleString('en-US')))
  })
})
