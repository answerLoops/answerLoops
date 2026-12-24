import { isAppManagedTrial } from './trial'

/**
 * Plan allowances reset at the start of each UTC calendar month, including on
 * annual subscriptions. Every count, limit check and overage invoice uses the
 * same boundaries, so the number on the Billing page is the number billed.
 */
export function utcMonthStart(now: Date = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))
}

type PeriodSubscription = {
  status: string
  stripeSubscriptionId: string | null
  currentPeriodStart: string | null
  paidStartedAt: string | null
}

/**
 * Where the current usage period starts for an org.
 *
 * - A trial this app runs counts across the whole trial, from its start.
 * - In the month an org starts paying, usage counts from that moment, so
 *   replies sent during the free trial are never billed as overage.
 * - Otherwise, the start of the UTC calendar month.
 */
export function usagePeriodStart(sub: PeriodSubscription | null, now: Date = new Date()): Date {
  const monthStart = utcMonthStart(now)
  if (!sub) return monthStart

  if (isAppManagedTrial(sub)) {
    const trialStart = sub.currentPeriodStart ? new Date(sub.currentPeriodStart) : null
    return trialStart && !Number.isNaN(trialStart.getTime()) ? trialStart : monthStart
  }

  if (sub.paidStartedAt) {
    const paidStart = new Date(sub.paidStartedAt)
    if (!Number.isNaN(paidStart.getTime()) && paidStart > monthStart && paidStart <= now) return paidStart
  }
  return monthStart
}

/** The UTC boundaries of a 'YYYY-MM' period: [start, end). */
export function periodBounds(period: string): { start: Date; end: Date } {
  const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(period)
  if (!match) throw new Error(`Invalid billing period: ${period}`)
  const year = Number(match[1])
  const month = Number(match[2]) - 1
  return { start: new Date(Date.UTC(year, month, 1)), end: new Date(Date.UTC(year, month + 1, 1)) }
}
