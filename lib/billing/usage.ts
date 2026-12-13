import { sql } from 'drizzle-orm'
import { getDb } from '@/lib/db/drizzle'
import { getSubscription } from '@/lib/db/queries/billing'
import {
  getMonthlyApiGenerations,
  getMonthlyApiGenerationAttempts,
  reserveApiGeneration,
  markApiGenerationBilled,
  deleteApiGeneration,
} from '@/lib/db/queries/api-generations'
import { getPlan, isOverLimit, blocksAtLimit, getDeploymentMode, isCloudMisconfigured, hasActiveAccess, type Plan } from './plans'
import { getOverageSettings } from '@/lib/db/queries/overage-settings'
import { overageAllows, trialReplyAllowance } from './overage'
import { isAppManagedTrial } from './trial'
import { checkUsageAlerts } from './usage-alerts'
import { logger } from '@/lib/logger'
import { usagePeriodStart } from './period'

export async function getMonthlyDeflections(orgId: number, from?: Date): Promise<number> {
  const db = getDb()
  const periodStart = from ?? usagePeriodStart(await getSubscription(orgId))

  const [[row], apiGenerations] = await Promise.all([
    db.execute(sql`
      SELECT COUNT(*)::int AS n
      FROM ai_assessments a
      JOIN tickets t ON t.id = a.ticket_id
      WHERE t.org_id = ${orgId}
        AND a.auto_deflected = 1
        AND t.created_at::timestamptz >= ${periodStart.toISOString()}::timestamptz
    `) as unknown as [{ n: number }],
    // generate_answer never creates a ticket, so its high-confidence calls
    // are tracked separately and folded into the same monthly count.
    getMonthlyApiGenerations(orgId, periodStart),
  ])

  return Number(row?.n ?? 0) + apiGenerations
}

/** What is stopping automated replies, for display; null when nothing is. */
export type ReplyBlocker = 'plan' | 'budget' | 'trial' | null

export async function checkDeflectionLimit(orgId: number): Promise<{
  allowed: boolean
  used: number
  limit: number | null
  planId: string
  blockedBy: ReplyBlocker
}> {
  const sub = await getSubscription(orgId)
  const periodStart = usagePeriodStart(sub)
  const used = await getMonthlyDeflections(orgId, periodStart)

  // Cloud deployment missing its Stripe key is a misconfiguration, not a
  // valid unmetered state — never let this fall through to the self-hosted
  // branch below, which would grant unlimited free usage to paying orgs.
  if (isCloudMisconfigured()) {
    return { allowed: false, used, limit: 0, planId: 'misconfigured', blockedBy: 'plan' }
  }

  // Self-hosted, no Stripe wired up — not metered. `used` is still real
  // (worth showing in Settings), there's just no cap to check it against.
  if (getDeploymentMode() === 'self-hosted') {
    return { allowed: true, used, limit: null, planId: 'self-hosted', blockedBy: null }
  }

  // No subscription row, or a status Stripe no longer considers paid
  // (canceled, unpaid, incomplete_expired, ...) — there is no free tier to
  // fall back to, so this is zero access, not a degraded plan.
  if (!hasActiveAccess(sub?.status)) {
    return { allowed: false, used, limit: 0, planId: sub?.planId ?? 'none', blockedBy: 'plan' }
  }

  const plan = getPlan(sub?.planId)
  if (!plan) {
    return { allowed: false, used, limit: 0, planId: sub?.planId ?? 'none', blockedBy: 'plan' }
  }

  if (!isMetered(sub, plan)) {
    return { allowed: true, used, limit: null, planId: plan.id, blockedBy: null }
  }

  // Same decision the reply paths make, read without the lock: this is for
  // display, and the reply paths re-check under it.
  const gate = await gateReply(getDb(), orgId, sub, plan, periodStart)
  const blockedBy: ReplyBlocker = gate.allowed
    ? null
    : gate.reason === 'trial-limit' ? 'trial' : gate.reason === 'budget-limit' ? 'budget' : 'plan'
  // For a trial, limit is the reply allowance. It is not shown to customers:
  // the status route drops it.
  return { allowed: gate.allowed, used, limit: gate.limit, planId: plan.id, blockedBy }
}

/**
 * How many generate_answer *attempts* an org gets per month, as a multiple of
 * its billed deflection allowance.
 *
 * Only high-confidence generations count as deflections, which is the right
 * billing rule — an org shouldn't pay for an answer the model wasn't
 * confident in. The side effect was that low-confidence calls incremented
 * nothing, so `checkDeflectionLimit` never tripped for them and a caller
 * whose questions consistently scored low could run an embedding plus two LLM
 * round trips at the full rate limit indefinitely, forever, for free. The
 * per-minute rate limit was the only ceiling on that spend.
 *
 * 5x is deliberately loose: a healthy caller lands well under it (most
 * questions against a populated KB score high), so this bites abuse and
 * pathological misuse rather than normal traffic. Tune here, not at call sites.
 */
export const GENERATION_ATTEMPT_MULTIPLIER = 5

/**
 * Advisory-lock class for per-org metering. Paired with the org id, this gives
 * every org its own lock, so two orgs never wait on each other.
 */
const METERING_LOCK_CLASS = 8231

type Executor = { execute: (q: ReturnType<typeof sql>) => Promise<unknown> }

/** Deflections so far this period: auto-deflected tickets plus billed generations. */
// created_at is stored as text (now()::text, '2026-12-01 10:00:00+00'), so
// every period comparison casts both sides to timestamptz. Compared as text,
// the space sorts before the 'T' of an ISO bound and the 1st of the month
// would never be counted.
async function countDeflections(tx: Executor, orgId: number, periodStart: Date): Promise<number> {
  const rows = (await tx.execute(sql`
    SELECT (
      SELECT COUNT(*)::int
      FROM ai_assessments a
      JOIN tickets t ON t.id = a.ticket_id
      WHERE t.org_id = ${orgId}
        AND a.auto_deflected = 1
        AND t.created_at::timestamptz >= ${periodStart.toISOString()}::timestamptz
    ) + (
      SELECT COUNT(*)::int
      FROM api_generations
      WHERE org_id = ${orgId}
        AND high_confidence = 1
        AND created_at::timestamptz >= ${periodStart.toISOString()}::timestamptz
    ) AS n
  `)) as unknown as [{ n: number }]
  return Number(rows[0]?.n ?? 0)
}

/** Every generate_answer call this period, billed or not. */
async function countAttempts(tx: Executor, orgId: number, periodStart: Date): Promise<number> {
  const rows = (await tx.execute(sql`
    SELECT COUNT(*)::int AS n
    FROM api_generations
    WHERE org_id = ${orgId}
      AND created_at::timestamptz >= ${periodStart.toISOString()}::timestamptz
  `)) as unknown as [{ n: number }]
  return Number(rows[0]?.n ?? 0)
}

export type GenerationReservation =
  | { granted: true; generationId: number }
  | { granted: false; reason: GenerationRefusal; used: number; limit: number; /** An app trial: its limits are not shown to the caller. */ trial?: true }

/**
 * Why a generation was turned down.
 *
 * - deflection-limit: no plan access, or a hard-cap plan at its allowance.
 * - budget-limit: a soft-cap plan whose owner's overage budget (or the lack of
 *   a card) stops answers.
 * - trial-limit: the trial's automated reply allowance is used up.
 * - attempt-limit: too many generate_answer calls for the period.
 */
export type GenerationRefusal = 'deflection-limit' | 'budget-limit' | 'trial-limit' | 'attempt-limit'

type ReplyGate =
  | { allowed: true; deflections: number; attemptLimit: number; limit: number | null }
  | { allowed: false; reason: Exclude<GenerationRefusal, 'attempt-limit'>; used: number; limit: number }

type Sub = Awaited<ReturnType<typeof getSubscription>>

// The missing-setting error is logged once per process, not once per reply.
let trialAllowanceMissingLogged = false

/**
 * Whether a metered org (a trial this app runs, or a plan with an allowance)
 * may send one more automated reply, and how many generate_answer attempts its
 * period allows. Callers run it inside the transaction that holds the org's
 * metering lock, so the count and the settings it reads are current.
 */
async function gateReply(
  tx: Executor,
  orgId: number,
  sub: Sub,
  plan: Plan,
  periodStart: Date
): Promise<ReplyGate> {
  const deflections = await countDeflections(tx, orgId, periodStart)

  if (sub && isAppManagedTrial(sub)) {
    const settings = await getOverageSettings(tx, orgId)
    const allowance = trialReplyAllowance(settings.trialAllowanceOverride)
    if (allowance === null) {
      if (!trialAllowanceMissingLogged) {
        trialAllowanceMissingLogged = true
        logger.error('Trial reply allowance is not configured; refusing automated replies', {
          module: 'billing/usage',
          orgId,
        })
      }
      return { allowed: false, reason: 'trial-limit', used: deflections, limit: 0 }
    }
    if (deflections >= allowance) {
      return { allowed: false, reason: 'trial-limit', used: deflections, limit: allowance }
    }
    return { allowed: true, deflections, attemptLimit: allowance * GENERATION_ATTEMPT_MULTIPLIER, limit: allowance }
  }

  const included = plan.deflectionsPerMonth
  if (included === null) {
    return { allowed: true, deflections, attemptLimit: Number.POSITIVE_INFINITY, limit: null }
  }

  if (blocksAtLimit(plan)) {
    if (isOverLimit(deflections, plan)) {
      return { allowed: false, reason: 'deflection-limit', used: deflections, limit: included }
    }
    return { allowed: true, deflections, attemptLimit: included * GENERATION_ATTEMPT_MULTIPLIER, limit: included }
  }

  // Soft cap: answers continue past the allowance and the overage is invoiced
  // at month close, unless the owner's budget (or a missing card) stops them.
  const settings = await getOverageSettings(tx, orgId)
  if (!overageAllows(plan, settings, deflections)) {
    return { allowed: false, reason: 'budget-limit', used: deflections, limit: included }
  }
  // The attempt ceiling grows with paid overage, so an org answering past its
  // allowance is not cut off by a ceiling sized for the allowance alone.
  return {
    allowed: true,
    deflections,
    attemptLimit: Math.max(included, deflections) * GENERATION_ATTEMPT_MULTIPLIER,
    limit: included,
  }
}

/**
 * Budget and cap alerts, checked once the lock is released after a metered
 * reply is counted or the budget refuses one. Not awaited: alerts send email,
 * and a reply never waits on that or fails because of it.
 */
function checkAlertsAfterGate(orgId: number): void {
  checkUsageAlerts(orgId).catch((error) => {
    logger.error('usage alert check failed', { module: 'billing/usage', orgId, error })
  })
}

/** Whether the org needs the metering lock and count at all. */
function isMetered(sub: Sub, plan: Plan): boolean {
  return plan.deflectionsPerMonth !== null || Boolean(sub && isAppManagedTrial(sub))
}

/**
 * Claims a generate_answer slot before any model work happens.
 *
 * Both ceilings are checked and the usage row is written inside one
 * transaction, serialized per org by an advisory lock. Checking and recording
 * as two separate round trips let concurrent callers all observe "allowed"
 * before any of their writes landed, so an org could pass a ceiling it had
 * already reached. Reserving up front also means the row exists while the call
 * is in flight, so a concurrent caller counts it.
 *
 * The lock is held only for the counting and the insert — never across the
 * embedding or model calls, which take seconds.
 *
 * The row is reserved as an attempt (`high_confidence = 0`). Call
 * `commitDeflection` once confidence is known to bill it. If the process dies
 * in between, the row stays an unbilled attempt: the caller is not charged for
 * a request that produced nothing, and the spend it did cost is still counted.
 */
export async function reserveGeneration(
  orgId: number,
  keyId?: number | null
): Promise<GenerationReservation> {
  // Cloud missing its Stripe key: misconfiguration, not unmetered — deny
  // rather than silently granting free usage.
  if (isCloudMisconfigured()) {
    return { granted: false, reason: 'deflection-limit', used: 0, limit: 0 }
  }

  // Self-hosted, no Stripe wired up — not metered, no ceiling to serialize
  // against, so no advisory lock or limit-counting query needed either.
  if (getDeploymentMode() === 'self-hosted') {
    const generationId = await reserveApiGeneration(orgId, keyId)
    return { granted: true, generationId }
  }

  const sub = await getSubscription(orgId)
  const periodStart = usagePeriodStart(sub)

  if (!hasActiveAccess(sub?.status)) {
    return { granted: false, reason: 'deflection-limit', used: 0, limit: 0 }
  }

  const plan = getPlan(sub?.planId)
  if (!plan) {
    return { granted: false, reason: 'deflection-limit', used: 0, limit: 0 }
  }

  if (!isMetered(sub, plan)) {
    const generationId = await reserveApiGeneration(orgId, keyId)
    return { granted: true, generationId }
  }

  const reservation = await getDb().transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${METERING_LOCK_CLASS}, ${orgId})`)

    const gate = await gateReply(tx, orgId, sub, plan, periodStart)
    if (!gate.allowed) {
      return { granted: false as const, reason: gate.reason, used: gate.used, limit: gate.limit }
    }

    const attempts = await countAttempts(tx, orgId, periodStart)
    if (attempts >= gate.attemptLimit) {
      return {
        granted: false as const,
        reason: 'attempt-limit' as const,
        used: attempts,
        limit: gate.attemptLimit,
        ...(sub && isAppManagedTrial(sub) ? { trial: true as const } : {}),
      }
    }

    const generationId = await reserveApiGeneration(orgId, keyId, tx)
    return { granted: true as const, generationId }
  })
  if (!reservation.granted && reservation.reason === 'budget-limit') checkAlertsAfterGate(orgId)
  return reservation
}

/**
 * Promotes a reserved generation to a billed deflection, if the org is still
 * under its limit.
 *
 * Re-checked under the same per-org lock rather than trusting the reservation:
 * confidence is only known after the model returns, so several in-flight calls
 * can each hold a reservation and then all turn out to be billable. Without
 * this the org would be billed past its plan limit.
 *
 * Returns false when the slot is gone. The caller still gets its answer — the
 * work is already paid for on our side — but it is not billed. That direction
 * is deliberate: at the boundary, give the answer away rather than charge for
 * something the plan did not cover.
 */
/**
 * Gives back a reservation whose request never reached the model.
 *
 * Attempts are counted against a multiple of the plan's deflection allowance,
 * so a reservation left behind by a request that was rejected after reserving
 * is indistinguishable from a real attempt and consumes quota the org never
 * used. Callers must release on every path between reserving and the model
 * call.
 *
 * Never call this once the model has been invoked — that attempt is real usage
 * whether or not the answer turned out to be billable.
 *
 * Best-effort by design: failing to release must not turn a handled rejection
 * into a 500, so this swallows and logs. The worst case is the pre-existing
 * behaviour of a stranded row.
 */
export async function releaseGeneration(generationId: number): Promise<void> {
  try {
    await deleteApiGeneration(generationId)
  } catch (e) {
    logger.error('releaseGeneration failed; reservation left stranded', {
      module: 'billing/usage',
      generationId,
      error: e,
    })
  }
}

export async function commitDeflection(orgId: number, generationId: number): Promise<boolean> {
  if (isCloudMisconfigured()) return false

  if (getDeploymentMode() === 'self-hosted') {
    await markApiGenerationBilled(generationId)
    return true
  }

  const sub = await getSubscription(orgId)
  const plan = getPlan(sub?.planId)

  // Access may have lapsed between reserveGeneration and commitDeflection
  // (e.g. the subscription was canceled mid-flight) — don't bill a slot
  // that no longer has a plan behind it. The caller already has its answer;
  // this only decides whether it's billed as a deflection.
  if (!plan) return false

  if (!isMetered(sub, plan)) {
    await markApiGenerationBilled(generationId)
    return true
  }

  const periodStart = usagePeriodStart(sub)

  const counted = await getDb().transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${METERING_LOCK_CLASS}, ${orgId})`)

    // Don't count a slot the plan, the trial allowance or the owner's budget
    // no longer covers. Inside the limits, count it: the reply went out, and
    // the count drives the allowance and the month's overage invoice.
    const gate = await gateReply(tx, orgId, sub, plan, periodStart)
    if (!gate.allowed) return { counted: false, budgetRefused: gate.reason === 'budget-limit' }

    await markApiGenerationBilled(generationId, tx)
    return { counted: true, budgetRefused: false }
  })
  if (counted.counted || counted.budgetRefused) checkAlertsAfterGate(orgId)
  return counted.counted
}

/**
 * Atomically decides whether a ticket's auto-deflect should count against the
 * plan's monthly limit, and persists that decision via `writeDecision` before
 * releasing the per-org advisory lock.
 *
 * The ingest auto-deflect path (unlike `reserveGeneration`/`commitDeflection`)
 * has no separate "attempt" row to reserve up front — the assessment is
 * already computed by the time this runs, and the only billable write is the
 * `ai_assessments.auto_deflected` flag itself. Checking the limit and writing
 * that flag as two separate steps let concurrent tickets for the same org all
 * observe "allowed" before any of their writes landed, so the org could pass
 * its limit. Holding the lock across both closes that gap.
 */
export async function reserveAutoDeflect(
  orgId: number,
  writeDecision: (tx: Pick<ReturnType<typeof getDb>, 'insert'>, autoDeflected: boolean) => Promise<void>
): Promise<boolean> {
  const db = getDb()

  if (isCloudMisconfigured()) {
    await writeDecision(db, false)
    return false
  }

  if (getDeploymentMode() === 'self-hosted') {
    await writeDecision(db, true)
    return true
  }

  const sub = await getSubscription(orgId)

  if (!hasActiveAccess(sub?.status)) {
    await writeDecision(db, false)
    return false
  }

  const plan = getPlan(sub?.planId)
  if (!plan) {
    await writeDecision(db, false)
    return false
  }

  if (!isMetered(sub, plan)) {
    await writeDecision(db, true)
    return true
  }

  const periodStart = usagePeriodStart(sub)

  const allowed = await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${METERING_LOCK_CLASS}, ${orgId})`)

    const gate = await gateReply(tx, orgId, sub, plan, periodStart)
    await writeDecision(tx, gate.allowed)
    return gate
  })
  if (allowed.allowed || allowed.reason === 'budget-limit') checkAlertsAfterGate(orgId)
  return allowed.allowed
}
