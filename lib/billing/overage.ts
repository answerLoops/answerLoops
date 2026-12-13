import type { BillingAlertKind, OverageChargeStatus } from '@/lib/db/schema'
import { overageCostCents, type Plan } from './plans'

/**
 * An org's overage spend controls, as the enforcement paths need them.
 *
 * budgetCents is the owner's monthly overage budget (null = none set).
 * stopAtBudget pauses automated answers once the month's overage would cost
 * more than that budget. hasPaymentMethod says whether the subscription has a
 * card to charge the overage to.
 */
export type OverageSettings = {
  budgetCents: number | null
  stopAtBudget: boolean
  hasPaymentMethod: boolean
}

function isSoftCap(plan: Plan): boolean {
  return plan.deflectionsPerMonth !== null && plan.overageRatePer100Cents !== null
}

/**
 * The most this org's overage may cost this month before automated answers
 * stop, or null when nothing stops them.
 *
 * Without a card there is nothing to charge, so the ceiling is zero: answers
 * stop at the plan's included allowance. With a card it is the owner's budget,
 * but only when they turned the stop on.
 */
export function effectiveBudgetCents(plan: Plan, s: OverageSettings): number | null {
  if (!isSoftCap(plan)) return null
  if (!s.hasPaymentMethod) return 0
  return s.stopAtBudget ? s.budgetCents : null
}

/**
 * Whether one more deflection may go out on a soft-cap plan, given how many
 * this period has used.
 *
 * Overage is charged per started block of 100, so the question is whether the
 * next deflection would make the period's overage cost more than the ceiling.
 * A $50 budget allows exactly 1,000 overage deflections; the 1,001st would
 * start an eleventh block. Hard-cap and unlimited plans are not decided here.
 */
export function overageAllows(plan: Plan, s: OverageSettings, deflectionsSoFar: number): boolean {
  const ceiling = effectiveBudgetCents(plan, s)
  if (ceiling === null) return true
  return overageCostCents(deflectionsSoFar + 1, plan) <= ceiling
}

export type BudgetAlertKind = Extract<BillingAlertKind, 'budget_75' | 'budget_90' | 'budget_100'>

const BUDGET_THRESHOLDS: ReadonlyArray<[BudgetAlertKind, number]> = [
  ['budget_75', 0.75],
  ['budget_90', 0.9],
  ['budget_100', 1],
]

/** Every budget alert whose threshold the period's overage cost has reached. */
export function budgetThresholdsReached(costCents: number, budgetCents: number): BudgetAlertKind[] {
  if (budgetCents <= 0) return costCents > 0 ? ['budget_100'] : []
  return BUDGET_THRESHOLDS.filter(([, share]) => costCents >= budgetCents * share).map(([kind]) => kind)
}

/**
 * How many automated replies a trial may send: the org's staff-set override,
 * otherwise the deployment's TRIAL_AI_REPLY_LIMIT.
 *
 * There is deliberately no fallback value. Null means the setting is missing
 * or not a positive whole number, which callers treat as a misconfiguration
 * and refuse, rather than letting trials answer without a limit.
 */
export function trialReplyAllowance(override: number | null): number | null {
  if (override !== null) return override
  const raw = process.env.TRIAL_AI_REPLY_LIMIT?.trim()
  if (!raw || !/^\d+$/.test(raw)) return null
  const value = Number(raw)
  return Number.isSafeInteger(value) && value > 0 ? value : null
}

/** The usage at which owners are told a reply cap is approaching: 90%. */
export function capWarningThreshold(limit: number): number {
  return Math.ceil(limit * 0.9)
}

/** The UTC calendar month a moment falls in, as 'YYYY-MM'. */
export function formatPeriod(d: Date): string {
  return d.toISOString().slice(0, 7)
}

/**
 * The Billing page's overage section, for a plan with overage. Sent to the
 * browser by GET /api/billing/status.
 */
export type BillingOverage = {
  softCap: boolean
  /** Replies past the included allowance this month. */
  overUnits: number
  /** What this month's overage costs so far, charged after the month ends. */
  accruedCents: number
  budgetCents: number | null
  stopAtBudget: boolean
  hasPaymentMethod: boolean
  /** Only the owner can change the budget. */
  editable: boolean
  /** 'budget' when the budget (or no card) has paused automated replies. */
  blockedBy: 'budget' | null
  history: Array<{ period: string; amountCents: number; status: OverageChargeStatus; invoiceUrl: string | null }>
}

/** The largest monthly overage budget an owner can set, in whole dollars. */
export const MAX_OVERAGE_BUDGET_DOLLARS = 100_000

/** "$65" for whole dollars, "$12.50" when there are cents. */
export function formatCents(cents: number): string {
  const whole = cents % 100 === 0
  const amount = (cents / 100).toLocaleString('en-US', {
    minimumFractionDigits: whole ? 0 : 2,
    maximumFractionDigits: whole ? 0 : 2,
  })
  return '$' + amount
}
