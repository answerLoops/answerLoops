import { annualMonthlyPrice, PLANS, type Plan } from '@/lib/billing/plans'
import { formatPrice } from '@/lib/marketing/pricing'

/**
 * How answerLoops is priced, as the /vs comparison pages describe it.
 *
 * One copy rather than a sentence retyped on every page: the pages used to
 * call the plans "flat", which stopped being true once Pro billed usage beyond
 * its allowance. Everything here is read from PLANS, so a change to a price,
 * an allowance or an overage rate shows up on every comparison page at once.
 */

const { standard, pro } = PLANS

function replies(plan: Plan): string {
  return plan.deflectionsPerMonth === null
    ? 'unlimited AI replies'
    : `an estimated ${plan.deflectionsPerMonth.toLocaleString('en-US')} AI replies`
}

/** What happens past a plan's allowance, e.g. "Pro bills $5 per 100 replies beyond it". */
function beyondAllowance(plan: Plan): string {
  return plan.overageRatePer100Cents === null
    ? `${plan.name} pauses at its limit`
    : `${plan.name} bills ${formatPrice(plan.overageRatePer100Cents)} per 100 replies beyond it`
}

/** The answerLoops cell of a comparison page's "Pricing model" row. */
export const OUR_PRICING_MODEL = `Plan per workspace, not per seat: from ${formatPrice(annualMonthlyPrice(standard))}/mo billed annually or ${formatPrice(standard.priceMonthly)}/mo billed monthly for ${replies(standard)}, or ${formatPrice(pro.priceMonthly)} for ${replies(pro)}. ${beyondAllowance(standard)}; ${beyondAllowance(pro)}.`

/**
 * The second half of a "Is answerLoops priced per seat?" answer, after any
 * competitor-specific opening sentence.
 */
export const OUR_PER_SEAT_ANSWER = `answerLoops plans are priced per workspace, not per person, starting at ${formatPrice(annualMonthlyPrice(standard))}/month billed annually or ${formatPrice(standard.priceMonthly)}/month billed monthly. The price depends on how many AI replies you need rather than how many people are on your team. ${beyondAllowance(standard)}; ${beyondAllowance(pro)}.`
