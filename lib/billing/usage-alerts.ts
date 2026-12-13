import { getDb } from '@/lib/db/drizzle'
import { getSubscription } from '@/lib/db/queries/billing'
import { claimBillingAlert } from '@/lib/db/queries/billing-alerts'
import { createNotification } from '@/lib/db/queries/notifications'
import { getOverageSettings } from '@/lib/db/queries/overage-settings'
import { sendBudgetAlertEmail, sendCapApproachingEmail } from '@/lib/email/send'
import { logger } from '@/lib/logger'
import { budgetThresholdsReached, capWarningThreshold, formatPeriod, overageAllows, trialReplyAllowance, type BudgetAlertKind } from './overage'
import { usagePeriodStart } from './period'
import { getDeploymentMode, getPlan, hasActiveAccess, overageCostCents } from './plans'
import { isAppManagedTrial } from './trial'
import { getMonthlyDeflections } from './usage'

const MOD = 'billing/usage-alerts'

const dollars = (cents: number) => `$${(cents / 100).toFixed(2).replace(/\.00$/, '')}`
const count = (n: number) => n.toLocaleString('en-US')

const PERCENT: Record<BudgetAlertKind, number> = { budget_75: 75, budget_90: 90, budget_100: 100 }

function budgetBellText(kind: BudgetAlertKind, budgetCents: number, stopped: boolean): string {
  if (kind !== 'budget_100') return `Overage is at ${PERCENT[kind]}% of this month's ${dollars(budgetCents)} budget.`
  return stopped
    ? `This month's ${dollars(budgetCents)} overage budget is used up. Automated replies are paused.`
    : `Overage passed this month's ${dollars(budgetCents)} budget. Replies continue because the stop is off.`
}

async function bell(orgId: number, message: string): Promise<void> {
  try {
    await createNotification('billing_alert', message, null, orgId)
  } catch (error) {
    logger.error('billing alert notification could not be saved', { module: MOD, orgId, error })
  }
}

async function email(send: () => Promise<boolean>, orgId: number, what: string): Promise<void> {
  try {
    await send()
  } catch (error) {
    logger.error('billing alert email failed', { module: MOD, orgId, what, error })
  }
}

/**
 * Sends the usage alerts an org has newly reached: 75%, 90% and 100% of the
 * owner's overage budget, and the warning at 90% of a reply cap (the trial's
 * allowance, or the included allowance on Pro without a card). Each goes to
 * the bell and to owners and admins by email, once per threshold per basis.
 *
 * When usage jumps past several thresholds at once, every one is claimed and
 * only the highest is sent, so nobody gets "75%" after "100%".
 *
 * Called after a reply is counted, and when the budget refuses one (an owner
 * who lowers the budget below this month's spend gets no more counted
 * replies). Never throws: an alert must not fail a reply.
 */
export async function checkUsageAlerts(orgId: number): Promise<void> {
  try {
    if (getDeploymentMode() === 'self-hosted') return

    const sub = await getSubscription(orgId)
    if (!sub || !hasActiveAccess(sub.status)) return
    const plan = getPlan(sub.planId)
    if (!plan) return

    const trial = isAppManagedTrial(sub)
    const softCap = plan.deflectionsPerMonth !== null && plan.overageRatePer100Cents !== null
    if (!trial && !softCap) return

    const settings = await getOverageSettings(getDb(), orgId)

    if (trial) {
      const allowance = trialReplyAllowance(settings.trialAllowanceOverride)
      if (allowance === null) return
      const used = await getMonthlyDeflections(orgId, usagePeriodStart(sub))
      if (used < capWarningThreshold(allowance)) return
      if (!(await claimBillingAlert(orgId, 'trial', 'cap_90', allowance))) return
      await bell(orgId, 'Your trial is close to its automated reply limit. Choose a plan on the Billing page to keep answering.')
      await email(() => sendCapApproachingEmail(orgId, { used, limit: allowance, variant: 'trial' }), orgId, 'cap_90')
      return
    }

    const included = plan.deflectionsPerMonth as number
    const period = formatPeriod(new Date())

    if (!settings.hasPaymentMethod) {
      const used = await getMonthlyDeflections(orgId, usagePeriodStart(sub))
      if (used < capWarningThreshold(included)) return
      if (!(await claimBillingAlert(orgId, period, 'cap_90', included))) return
      await bell(orgId, `Automated replies are at ${count(used)} of the ${count(included)} included this month. Add a card to keep answering past it.`)
      await email(() => sendCapApproachingEmail(orgId, { used, limit: included, variant: 'no_card' }), orgId, 'cap_90')
      return
    }

    const budgetCents = settings.budgetCents
    if (budgetCents === null) return
    const used = await getMonthlyDeflections(orgId, usagePeriodStart(sub))
    const spentCents = overageCostCents(used, plan)
    const reached = budgetThresholdsReached(spentCents, budgetCents)
    // Overage is charged in whole blocks, so with the stop on, spend can halt
    // short of the budget (a $52 budget stops at $50). Once the next reply no
    // longer fits, replies are paused: that is the 100% alert.
    if (
      settings.stopAtBudget &&
      !reached.includes('budget_100') &&
      !overageAllows(plan, { budgetCents, stopAtBudget: true, hasPaymentMethod: true }, used)
    ) {
      reached.push('budget_100')
    }
    if (reached.length === 0) return

    const fresh: BudgetAlertKind[] = []
    for (const kind of reached) {
      if (await claimBillingAlert(orgId, period, kind, budgetCents)) fresh.push(kind)
    }
    const highest = fresh.at(-1)
    if (!highest) return

    const stopped = highest === 'budget_100' && settings.stopAtBudget
    await bell(orgId, budgetBellText(highest, budgetCents, stopped))
    await email(() => sendBudgetAlertEmail(orgId, { kind: highest, spentCents, budgetCents, stopped }), orgId, highest)
  } catch (error) {
    logger.error('usage alert check failed', { module: MOD, orgId, error })
  }
}
