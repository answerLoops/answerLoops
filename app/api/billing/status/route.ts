import { NextResponse } from 'next/server'
import { requireOrgAccess } from '@/lib/auth/org'
import { getSubscription } from '@/lib/db/queries/billing'
import { checkDeflectionLimit } from '@/lib/billing/usage'
import { isAppManagedTrial } from '@/lib/billing/trial'
import { getPlan, overageCostCents, overageUnits } from '@/lib/billing/plans'
import type { BillingOverage } from '@/lib/billing/overage'
import { getDb } from '@/lib/db/drizzle'
import { getOverageSettings } from '@/lib/db/queries/overage-settings'
import { listRecentCharges } from '@/lib/db/queries/overage-charges'
import { logger } from '@/lib/logger'

const MOD = 'api/billing/status'

export async function GET() {
  const access = await requireOrgAccess()
  if (!access.ok) return NextResponse.json({ error: access.error }, { status: 401 })

  const orgId = access.orgId

  try {
    const [sub, usage] = await Promise.all([
      getSubscription(orgId),
      checkDeflectionLimit(orgId),
    ])

    // 'none' means no subscription row exists yet — not the same as an
    // active plan. There is no free tier, so this must not default to 'active'.
    const status = sub?.status ?? 'none'
    const isTrialing = status === 'trialing'
    const isAppTrial = !!sub && isAppManagedTrial(sub)

    let overage: BillingOverage | null = null
    const plan = getPlan(usage.planId)
    if (!isAppTrial && plan && plan.deflectionsPerMonth !== null && plan.overageRatePer100Cents !== null) {
      const [settings, history] = await Promise.all([
        getOverageSettings(getDb(), orgId),
        listRecentCharges(orgId, 12),
      ])
      overage = {
        softCap: true,
        overUnits: overageUnits(usage.used, plan),
        accruedCents: overageCostCents(usage.used, plan),
        budgetCents: settings.budgetCents,
        stopAtBudget: settings.stopAtBudget,
        hasPaymentMethod: settings.hasPaymentMethod,
        editable: access.role === 'owner',
        blockedBy: usage.blockedBy === 'budget' ? 'budget' : null,
        history: history.map((row) => ({
          period: row.period,
          amountCents: row.amountCents ?? 0,
          status: row.status,
          invoiceUrl: row.hostedInvoiceUrl ?? null,
        })),
      }
    }

    return NextResponse.json({
      planId: usage.planId,
      status,
      isTrialing,
      // A trial this app runs, with no card and no Stripe subscription behind
      // it: there is no billing portal to open, and "subscribe" is the action.
      isAppTrial,
      trialEndsAt: sub?.trialEndsAt ?? null,
      used: usage.used,
      // A trial's reply allowance is not shown, so its limit never reaches
      // the browser; trialRepliesPaused says when it has stopped replies.
      limit: isAppTrial ? null : usage.limit,
      ...(isAppTrial ? { trialRepliesPaused: usage.blockedBy === 'trial' } : {}),
      cancelAtPeriodEnd: sub?.cancelAtPeriodEnd ?? false,
      currentPeriodEnd: sub?.currentPeriodEnd ?? null,
      overage,
    })
  } catch (err) {
    logger.error('failed to load billing status', { module: MOD, orgId, error: err })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
