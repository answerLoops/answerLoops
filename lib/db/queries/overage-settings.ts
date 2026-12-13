import { eq, sql } from 'drizzle-orm'
import { getDb } from '../drizzle'
import { orgs } from '../schema'
import type { OverageSettings } from '@/lib/billing/overage'

type Executor = { execute: (q: ReturnType<typeof sql>) => Promise<unknown> }

export type OrgOverageSettings = OverageSettings & { trialAllowanceOverride: number | null }

type Row = {
  overage_budget_cents: number | null
  overage_stop_at_budget: boolean | null
  trial_reply_allowance: number | null
  has_payment_method: boolean | null
}

/**
 * An org's overage controls and whether its subscription has a card.
 *
 * Takes the executor so the metering paths can read it inside the transaction
 * that holds the org's advisory lock: a budget the owner lowers mid-burst then
 * applies to the very next reply.
 */
export async function getOverageSettings(exec: Executor, orgId: number): Promise<OrgOverageSettings> {
  const rows = (await exec.execute(sql`
    SELECT o.overage_budget_cents, o.overage_stop_at_budget, o.trial_reply_allowance, s.has_payment_method
    FROM orgs o
    LEFT JOIN subscriptions s ON s.org_id = o.id
    WHERE o.id = ${orgId}
  `)) as unknown as Row[]
  const row = rows[0]
  return {
    budgetCents: row?.overage_budget_cents ?? null,
    stopAtBudget: row?.overage_stop_at_budget ?? false,
    hasPaymentMethod: row?.has_payment_method ?? false,
    trialAllowanceOverride: row?.trial_reply_allowance ?? null,
  }
}

/**
 * Saves the owner's overage budget (cents, or null for none) and whether
 * automated answers stop at it. The migration refuses the stop without a
 * budget; the route validates first so the owner gets a clear error.
 */
export async function setOverageSettings(
  orgId: number,
  settings: { budgetCents: number | null; stopAtBudget: boolean }
): Promise<void> {
  await getDb()
    .update(orgs)
    .set({ overageBudgetCents: settings.budgetCents, overageStopAtBudget: settings.stopAtBudget })
    .where(eq(orgs.id, orgId))
}
