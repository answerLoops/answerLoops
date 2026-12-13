import { and, desc, eq, inArray, ne, sql } from 'drizzle-orm'
import { getDb } from '../drizzle'
import { overageCharges, subscriptions, type OverageChargeStatus } from '../schema'

/**
 * Applies an overage invoice's status from Stripe to its ledger row.
 *
 * A paid invoice stays paid: a late payment_failed delivered after invoice.paid
 * never moves it back. The hosted invoice link is kept when Stripe sends one.
 */
export async function setOverageChargeStatus(
  stripeInvoiceId: string,
  status: OverageChargeStatus,
  hostedInvoiceUrl?: string | null
): Promise<void> {
  await getDb()
    .update(overageCharges)
    .set({
      status,
      ...(hostedInvoiceUrl ? { hostedInvoiceUrl } : {}),
      updatedAt: sql`now()`,
    })
    .where(and(eq(overageCharges.stripeInvoiceId, stripeInvoiceId), ne(overageCharges.status, 'paid')))
}

type ChargePatch = Partial<
  Pick<typeof overageCharges.$inferInsert, 'stripeInvoiceId' | 'stripeInvoiceItemId' | 'hostedInvoiceUrl' | 'lastError'>
> & { status?: 'invoiced' }

/**
 * Saves the month-close job's progress on a ledger row. Only the Stripe ids,
 * link, error and status change; the snapshot columns never do.
 *
 * The move to 'invoiced' applies only to a row still pending: finalizing an
 * invoice can charge it at once, and invoice.paid may already have marked the
 * row paid by the time the job saves.
 */
export async function updateOverageCharge(id: number, patch: ChargePatch): Promise<void> {
  const { status, ...fields } = patch
  await getDb()
    .update(overageCharges)
    .set({
      ...fields,
      ...(status ? { status: sql`CASE WHEN ${overageCharges.status} = 'pending' THEN ${status} ELSE ${overageCharges.status} END` } : {}),
      updatedAt: sql`now()`,
    })
    .where(eq(overageCharges.id, id))
}

export type OverageCandidate = { orgId: number; planId: string; paidStartedAt: string | null }

/**
 * Orgs that may owe overage for the month starting at periodStart: on one of
 * the given plans with a Stripe subscription, and either still paying (active
 * or past due) or canceled with their last paid period reaching into the
 * month. App trials have no Stripe subscription and are never billed.
 */
export async function listOverageCandidates(planIds: string[], periodStart: Date): Promise<OverageCandidate[]> {
  if (planIds.length === 0) return []
  const rows = await getDb()
    .select({ orgId: subscriptions.orgId, planId: subscriptions.planId, paidStartedAt: subscriptions.paidStartedAt })
    .from(subscriptions)
    .where(
      and(
        inArray(subscriptions.planId, planIds),
        sql`${subscriptions.stripeSubscriptionId} IS NOT NULL`,
        sql`(
          ${subscriptions.status} IN ('active', 'past_due')
          OR (${subscriptions.status} = 'canceled'
              AND ${subscriptions.currentPeriodEnd}::timestamptz > ${periodStart.toISOString()}::timestamptz)
        )`
      )
    )
  return rows.map((r) => ({ ...r, paidStartedAt: r.paidStartedAt ? r.paidStartedAt.toISOString() : null }))
}

/**
 * An org's counted automated replies in [from, to): auto-deflected tickets by
 * ticket creation, plus high-confidence generate_answer calls. The same rule
 * as the live count in lib/billing/usage.ts, with an end bound. created_at is
 * text, so both sides are compared as timestamps.
 */
export async function countDeflectionsBetween(orgId: number, from: Date, to: Date): Promise<number> {
  const start = from.toISOString()
  const end = to.toISOString()
  const rows = (await getDb().execute(sql`
    SELECT (
      SELECT COUNT(*)::int
      FROM ai_assessments a
      JOIN tickets t ON t.id = a.ticket_id
      WHERE t.org_id = ${orgId}
        AND a.auto_deflected = 1
        AND t.created_at::timestamptz >= ${start}::timestamptz
        AND t.created_at::timestamptz < ${end}::timestamptz
    ) + (
      SELECT COUNT(*)::int
      FROM api_generations
      WHERE org_id = ${orgId}
        AND high_confidence = 1
        AND created_at::timestamptz >= ${start}::timestamptz
        AND created_at::timestamptz < ${end}::timestamptz
    ) AS n
  `)) as unknown as { n: number }[]
  return Number(rows[0]?.n ?? 0)
}

export type OverageSnapshot = Pick<
  typeof overageCharges.$inferInsert,
  'orgId' | 'period' | 'planId' | 'deflections' | 'included' | 'overageUnits' | 'blocks' | 'rateCents' | 'amountCents'
>

/**
 * Records a closed month's overage for an org. The first write wins: a later
 * or concurrent run for the same org and month changes nothing, so what was
 * billed is what was recorded.
 */
export async function insertOverageSnapshot(row: OverageSnapshot): Promise<void> {
  await getDb().insert(overageCharges).values(row).onConflictDoNothing({ target: [overageCharges.orgId, overageCharges.period] })
}

/** Ledger rows not yet invoiced, with the Stripe ids to bill them to. */
export async function listPendingCharges() {
  return getDb()
    .select({
      id: overageCharges.id,
      orgId: overageCharges.orgId,
      period: overageCharges.period,
      planId: overageCharges.planId,
      deflections: overageCharges.deflections,
      included: overageCharges.included,
      overageUnits: overageCharges.overageUnits,
      blocks: overageCharges.blocks,
      rateCents: overageCharges.rateCents,
      amountCents: overageCharges.amountCents,
      status: overageCharges.status,
      stripeInvoiceId: overageCharges.stripeInvoiceId,
      stripeInvoiceItemId: overageCharges.stripeInvoiceItemId,
      hostedInvoiceUrl: overageCharges.hostedInvoiceUrl,
      lastError: overageCharges.lastError,
      stripeCustomerId: subscriptions.stripeCustomerId,
      stripeSubscriptionId: subscriptions.stripeSubscriptionId,
    })
    .from(overageCharges)
    .leftJoin(subscriptions, eq(subscriptions.orgId, overageCharges.orgId))
    .where(eq(overageCharges.status, 'pending'))
    .orderBy(overageCharges.period, overageCharges.id)
}

/** An org's most recent overage charges, newest month first. */
export async function listRecentCharges(orgId: number, limit = 12) {
  return getDb()
    .select({
      period: overageCharges.period,
      amountCents: overageCharges.amountCents,
      status: overageCharges.status,
      hostedInvoiceUrl: overageCharges.hostedInvoiceUrl,
    })
    .from(overageCharges)
    .where(eq(overageCharges.orgId, orgId))
    .orderBy(desc(overageCharges.period))
    .limit(limit)
}
