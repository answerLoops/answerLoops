import { NextResponse } from 'next/server'
import { requireOrgAccess } from '@/lib/auth/org'
import { MAX_OVERAGE_BUDGET_DOLLARS } from '@/lib/billing/overage'
import { getPlan } from '@/lib/billing/plans'
import { isAppManagedTrial } from '@/lib/billing/trial'
import { getSubscription } from '@/lib/db/queries/billing'
import { setOverageSettings } from '@/lib/db/queries/overage-settings'
import { logger } from '@/lib/logger'

const MOD = 'api/billing/overage-settings'

function parse(body: unknown): { budgetDollars: number | null; stopAtBudget: boolean } | string {
  if (typeof body !== 'object' || body === null) return 'Expected a JSON object.'
  const { budgetDollars, stopAtBudget } = body as Record<string, unknown>
  if (typeof stopAtBudget !== 'boolean') return 'stopAtBudget must be true or false.'
  if (budgetDollars !== null) {
    if (typeof budgetDollars !== 'number' || !Number.isInteger(budgetDollars) || budgetDollars < 0 || budgetDollars > MAX_OVERAGE_BUDGET_DOLLARS) {
      return `budgetDollars must be a whole number of dollars from 0 to ${MAX_OVERAGE_BUDGET_DOLLARS.toLocaleString('en-US')}, or null for no budget.`
    }
  }
  if (stopAtBudget && budgetDollars === null) return 'Set a budget before turning on the stop.'
  return { budgetDollars: budgetDollars as number | null, stopAtBudget }
}

/**
 * Sets the monthly overage budget and whether automated answers stop when it
 * is reached. Owner only, and only on a plan that bills overage: during the
 * trial there is no overage to budget for.
 */
export async function PATCH(request: Request) {
  const access = await requireOrgAccess(['owner'])
  if (!access.ok) {
    return NextResponse.json({ error: access.error }, { status: access.error === 'Unauthorized' ? 401 : 403 })
  }

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Expected a JSON object.' }, { status: 400 })
  }
  const parsed = parse(body)
  if (typeof parsed === 'string') return NextResponse.json({ error: parsed }, { status: 400 })

  const orgId = access.orgId
  try {
    const sub = await getSubscription(orgId)
    if (sub && isAppManagedTrial(sub)) {
      return NextResponse.json({ error: 'Overage budgets are available once your trial ends.' }, { status: 409 })
    }
    const plan = getPlan(sub?.planId)
    if (!plan || plan.deflectionsPerMonth === null || plan.overageRatePer100Cents === null) {
      return NextResponse.json({ error: 'Your plan does not bill overage.' }, { status: 409 })
    }

    const settings = {
      budgetCents: parsed.budgetDollars === null ? null : parsed.budgetDollars * 100,
      stopAtBudget: parsed.stopAtBudget,
    }
    await setOverageSettings(orgId, settings)
    logger.info('Overage budget updated', { module: MOD, orgId, ...settings })
    return NextResponse.json(settings)
  } catch (err) {
    logger.error('failed to save overage budget', { module: MOD, orgId, error: err })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
