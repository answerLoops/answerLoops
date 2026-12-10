import { and, eq, isNull, sql } from 'drizzle-orm'
import { getDb } from '../drizzle'
import { invitations, memberships, users } from '../schema'
import { deleteOrgWithDependents } from './orgs'
import { isDisposableStarterOrg } from './members'

/**
 * How long an account that never accepted the terms is kept before the sweep
 * removes it. Long enough that nobody part-way through signing up is touched.
 */
export const UNCONFIRMED_ACCOUNT_GRACE_HOURS = 24

/**
 * Accounts that were created by signing in but never confirmed: no recorded
 * acceptance of the terms, older than the grace period.
 *
 * Sign-in used to create the account, its workspace and its membership before
 * the person had agreed to anything, so choosing the wrong account in the
 * provider's chooser left one behind. Sign-in no longer writes anything for a
 * new identity (lib/auth/pending-signup.ts), so these are left over from
 * before that change. Every account that existed before the terms step was
 * recorded as having accepted them (migration 0067), so a missing acceptance
 * always means an account nobody confirmed.
 */
export async function getUnconfirmedAccounts(now: Date = new Date()): Promise<number[]> {
  const cutoff = new Date(now.getTime() - UNCONFIRMED_ACCOUNT_GRACE_HOURS * 60 * 60 * 1000)
  const rows = await getDb()
    .select({ id: users.id })
    .from(users)
    .where(and(isNull(users.termsAcceptedAt), sql`${users.createdAt}::timestamptz < ${cutoff.toISOString()}::timestamptz`))
  return rows.map((r) => r.id)
}

export type UnconfirmedAccountOutcome = 'removed' | 'kept'

/**
 * Removes one unconfirmed account and the empty starter workspace sign-in made
 * for it, or leaves everything alone when anything about it is not untouched.
 *
 * Kept, with nothing changed, when the person has since accepted the terms,
 * belongs to any workspace as anything other than its only owner, or owns a
 * workspace that has been set up or has paid billing (the same test that
 * decides whether an invitee's starter workspace can go; see
 * isDisposableStarterOrg). One transaction, so it is all or nothing.
 */
export async function removeUnconfirmedAccount(userId: number): Promise<UnconfirmedAccountOutcome> {
  return getDb().transaction(async (tx) => {
    const [user] = await tx
      .select({ termsAcceptedAt: users.termsAcceptedAt })
      .from(users)
      .where(eq(users.id, userId))
      .for('update')
    if (!user || user.termsAcceptedAt) return 'kept'

    const owned = await tx
      .select({ orgId: memberships.orgId, role: memberships.role })
      .from(memberships)
      .where(eq(memberships.userId, userId))
    for (const m of owned) {
      if (m.role !== 'owner') return 'kept'
      if (!(await isDisposableStarterOrg(tx, m.orgId, userId))) return 'kept'
    }
    for (const m of owned) await deleteOrgWithDependents(tx, m.orgId)

    // Only a confirmed account can invite anyone, but the reference would
    // otherwise block the delete, so it is cleared rather than assumed absent.
    await tx.update(invitations).set({ invitedBy: null }).where(eq(invitations.invitedBy, userId))
    await tx.delete(users).where(eq(users.id, userId))
    return 'removed'
  })
}
