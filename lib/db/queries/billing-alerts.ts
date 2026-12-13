import { getDb } from '../drizzle'
import { billingAlerts, type BillingAlertKind } from '../schema'

/**
 * Claims one usage alert for an org, so it is sent once.
 *
 * scope is the 'YYYY-MM' period, or 'trial'; basis is the number the alert
 * fired against (the budget in cents, or the reply cap), so a changed budget
 * or a raised cap can alert again. Returns false when it was already claimed.
 */
export async function claimBillingAlert(
  orgId: number,
  scope: string,
  kind: BillingAlertKind,
  basis: number
): Promise<boolean> {
  const rows = await getDb()
    .insert(billingAlerts)
    .values({ orgId, scope, kind, basis })
    .onConflictDoNothing()
    .returning({ id: billingAlerts.id })
  return rows.length > 0
}
