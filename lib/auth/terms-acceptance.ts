import { and, eq, sql } from 'drizzle-orm'
import { getDb } from '@/lib/db/drizzle'
import { memberships, users } from '@/lib/db/schema'
import { beginTrial, type TrialTrigger } from '@/lib/auth/signup'
import { TERMS_VERSION } from '@/lib/legal/terms'
import { logger } from '@/lib/logger'

/**
 * Records that this person accepted the terms, stores their product-updates
 * choice, and starts the free trial for the workspace they own.
 *
 * Shared by the two ways someone reaches the terms: confirming a brand-new
 * account (lib/auth/pending-signup.ts) and an existing account that has not
 * accepted them yet (lib/actions/terms.ts). Acceptance is kept from the first
 * time it was given and never overwritten; the product-updates choice is
 * whatever was submitted this time. The trial goes through the ledger
 * (lib/billing/trial.ts), so calling this twice cannot start a second one.
 *
 * `trigger` says whether the account was just created (the confirm step) or
 * already existed (an existing account accepting the terms), which decides
 * what the trial emails say.
 *
 * Returns false when the user no longer exists, in which case nothing changed.
 */
export async function recordTermsAndStartTrial(input: {
  userId: number
  marketing: boolean
  trigger: TrialTrigger
}): Promise<boolean> {
  const { userId } = input
  const marketing = input.marketing === true
  const db = getDb()
  const now = new Date()

  const [user] = await db
    .update(users)
    .set({
      termsAcceptedAt: sql`COALESCE(${users.termsAcceptedAt}, ${now.toISOString()}::timestamptz)`,
      termsVersion: sql`COALESCE(${users.termsVersion}, ${TERMS_VERSION})`,
      marketingOptIn: marketing,
      marketingOptInAt: marketing ? sql`COALESCE(${users.marketingOptInAt}, ${now.toISOString()}::timestamptz)` : null,
    })
    .where(eq(users.id, userId))
    .returning({ email: users.email, name: users.name, providerAccountId: users.providerAccountId })
  if (!user?.email) return false

  // The trial belongs to the workspace this person owns.
  const [owned] = await db
    .select({ orgId: memberships.orgId })
    .from(memberships)
    .where(and(eq(memberships.userId, userId), eq(memberships.role, 'owner')))
    .orderBy(memberships.createdAt)
    .limit(1)

  if (owned) {
    await beginTrial({
      userId,
      orgId: owned.orgId,
      email: user.email,
      name: user.name,
      providerAccountId: user.providerAccountId,
      trigger: input.trigger,
    })
  } else {
    // An invited teammate with no workspace of their own has no trial to start.
    logger.info('Terms accepted with no owned workspace; no trial started', { module: 'auth/terms-acceptance', userId })
  }
  return true
}
