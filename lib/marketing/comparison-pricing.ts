import { PLANS, type Plan } from '@/lib/billing/plans'
import { STARTING_ANNUAL_MONTHLY_PRICE, STARTING_MONTHLY_PRICE } from '@/lib/marketing/plan-summary'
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

/** Plans are workspace-based; keep metered usage secondary and avoid asserting live billing configuration. */
export const OUR_PRICING_MODEL = `Per workspace, not per seat. Standard starts at ${STARTING_ANNUAL_MONTHLY_PRICE}/mo billed annually (${STARTING_MONTHLY_PRICE}/mo monthly); Pro is ${formatPrice(pro.priceMonthly)}/mo billed monthly. Standard includes ${replies(standard)} and Pro ${replies(pro)}; usage limits and overage terms vary by plan.`

export const OUR_PER_SEAT_ANSWER = `Hosted plans are priced per workspace, not per person, starting at ${STARTING_ANNUAL_MONTHLY_PRICE}/mo billed annually (${STARTING_MONTHLY_PRICE}/mo monthly). Compare plan features and usage limits on the pricing page.`
