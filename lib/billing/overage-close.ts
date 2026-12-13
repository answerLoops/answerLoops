import {
  countDeflectionsBetween,
  insertOverageSnapshot,
  listOverageCandidates,
  listPendingCharges,
} from '@/lib/db/queries/overage-charges'
import { logger } from '@/lib/logger'
import { formatPeriod } from './overage'
import { invoiceOverage } from './overage-invoice'
import { periodBounds, utcMonthStart } from './period'
import { getPlan, overageCostCents, overageUnits, PLANS, type Plan } from './plans'

const MOD = 'billing/overage-close'

// Replies still being recorded at midnight (an auto-deflect decided just after
// a ticket created at 23:59) land before the month is snapshotted.
const SETTLE_MS = 60 * 60 * 1000

function softCapPlans(): Plan[] {
  return Object.values(PLANS).filter((p) => p.deflectionsPerMonth !== null && p.overageRatePer100Cents !== null)
}

/** The latest month that has closed and settled by `now`, as 'YYYY-MM'. */
function closablePeriod(now: Date): string {
  const settled = new Date(now.getTime() - SETTLE_MS)
  const lastStart = utcMonthStart(new Date(utcMonthStart(settled).getTime() - 1))
  return formatPeriod(lastStart)
}

/**
 * Closes the most recent settled UTC month for Pro overage, then invoices
 * every ledger row still pending (that month's, and any earlier month whose
 * invoice failed before).
 *
 * The snapshot for an org and month is written once and never changed. The
 * invoicing is safe to repeat (lib/billing/overage-invoice.ts), so the bot
 * calls this hourly and a failed invoice is retried on the next call.
 */
export async function runOverageClose(now: Date = new Date()): Promise<{
  considered: number
  invoiced: number
  failed: number
  retryPending: boolean
}> {
  const period = closablePeriod(now)
  const { start, end } = periodBounds(period)
  const plans = softCapPlans()

  const candidates = await listOverageCandidates(plans.map((p) => p.id), start)
  for (const candidate of candidates) {
    const plan = getPlan(candidate.planId)
    if (!plan || plan.deflectionsPerMonth === null || plan.overageRatePer100Cents === null) continue

    // The month an org started paying counts from that moment, so replies
    // sent during its free trial are never billed.
    const paidStart = candidate.paidStartedAt ? new Date(candidate.paidStartedAt) : null
    const from = paidStart && paidStart > start && paidStart < end ? paidStart : start

    const deflections = await countDeflectionsBetween(candidate.orgId, from, end)
    const units = overageUnits(deflections, plan)
    if (units <= 0) continue

    await insertOverageSnapshot({
      orgId: candidate.orgId,
      period,
      planId: plan.id,
      deflections,
      included: plan.deflectionsPerMonth,
      overageUnits: units,
      blocks: Math.ceil(units / 100),
      rateCents: plan.overageRatePer100Cents,
      amountCents: overageCostCents(deflections, plan),
    })
  }

  let invoiced = 0
  let failed = 0
  for (const charge of await listPendingCharges()) {
    const outcome = await invoiceOverage(charge)
    if (outcome === 'invoiced') invoiced += 1
    else failed += 1
  }

  if (failed > 0) logger.warn('overage close left invoices to retry', { module: MOD, period, failed })
  return { considered: candidates.length, invoiced, failed, retryPending: failed > 0 }
}
