import { describe, it, expect } from 'vitest'
import { annualMonthlyPrice, PLANS, TRIAL_DAYS } from '@/lib/billing/plans'
import { TRIAL_CTA_NOTE, TRIAL_PRICE_AFTER, STARTING_MONTHLY_PRICE, INCLUDED_AI_SUMMARY } from '@/lib/marketing/plan-summary'

// Numbers in this copy come from lib/billing/plans.ts, never retyped, so the
// marketing copy cannot drift from what the product charges and allows.

describe('plan summary copy', () => {
  it('gives the no-card promise, the trial length and the Standard price from the plan table', () => {
    expect(TRIAL_CTA_NOTE).toBe(
      `No credit card required. Every feature is free for ${TRIAL_DAYS} days. $${annualMonthlyPrice(PLANS.standard) / 100}/month billed annually or $${PLANS.standard.priceMonthly / 100} month to month.`
    )
    expect(STARTING_MONTHLY_PRICE).toBe(`$${PLANS.standard.priceMonthly / 100}`)
    expect(TRIAL_PRICE_AFTER).toContain(`$${annualMonthlyPrice(PLANS.standard) / 100}/month billed annually`)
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
