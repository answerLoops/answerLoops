import { eq, and } from 'drizzle-orm'
import { sql } from 'drizzle-orm'
import { getDb } from '../drizzle'
import {
  discordGuilds,
  githubRepos,
  integrations,
  kbArticles,
  kbSources,
  memberships,
  orgs,
  subscriptions,
  tickets,
  users,
} from '../schema'
import { deleteOrgWithDependents } from './orgs'
import { acceptInvitation } from './invitations'

type Db = ReturnType<typeof getDb>
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]

interface Member {
  membership_id: number
  user_id: number
  org_id: number
  role: string
  joined_at: string
  email: string | null
  name: string | null
  image: string | null
  /** An admin added this member to the daily email. Owners and admins get it without this. */
  digest_approved: boolean
  /** This person turned the daily email off for this workspace. */
  digest_opted_out: boolean
}

export async function getOrgMembers(orgId: number): Promise<Member[]> {
  const rows = await getDb()
    .select({
      membership_id: memberships.id,
      user_id: memberships.userId,
      org_id: memberships.orgId,
      role: memberships.role,
      joined_at: memberships.createdAt,
      email: users.email,
      name: users.name,
      image: users.image,
      digest_approved: memberships.digestApproved,
      digest_opted_out: memberships.digestOptedOut,
    })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(eq(memberships.orgId, orgId))
    .orderBy(memberships.createdAt)
  return rows
}

/**
 * The org's owner, for the one message addressed to a person rather than to a
 * workspace: the welcome email sent when an org first subscribes.
 *
 * The Stripe webhook knows an org id and nothing about people, and the session
 * it carries holds whatever address Stripe collected at checkout, which is not
 * necessarily the account that signed up. The membership table is the
 * authoritative answer to "whose workspace is this".
 *
 * Ordered by join date so the founding owner wins if ownership was later
 * shared — they are the one who started the trial.
 */
export async function getOrgOwner(orgId: number): Promise<{ email: string | null; name: string | null } | null> {
  const [row] = await getDb()
    .select({ email: users.email, name: users.name })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(memberships.orgId, orgId), eq(memberships.role, 'owner')))
    .orderBy(memberships.createdAt)
    .limit(1)
  return row ?? null
}

/**
 * Adds a membership, or does nothing if this user already belongs to the org.
 *
 * Each user has at most one membership per org (the unique index on
 * user_id, org_id), and the conflict target names that index, so two
 * concurrent joins end with one row rather than an error or a duplicate.
 * Returns whether a new row was written. Pass a transaction handle to make the
 * insert part of a larger unit of work.
 */
export async function addMember(
  userId: number,
  orgId: number,
  role: string,
  executor: Db | Tx = getDb()
): Promise<boolean> {
  const inserted = await executor
    .insert(memberships)
    .values({ userId, orgId, role })
    .onConflictDoNothing({ target: [memberships.userId, memberships.orgId] })
    .returning({ id: memberships.id })
  return inserted.length > 0
}

/**
 * Removes a user from an org: every membership row for that (user, org) pair,
 * so nothing is left behind that still grants access. Access is checked live
 * against this table on every request (resolveOrgAccess in
 * lib/auth/membership.ts), so the removal takes effect on the member's next
 * request.
 */
export async function removeMember(userId: number, orgId: number): Promise<void> {
  await getDb()
    .delete(memberships)
    .where(and(eq(memberships.userId, userId), eq(memberships.orgId, orgId)))
}

/**
 * Whether the org a person is leaving is the untouched starter workspace that
 * sign-in created for them, and so can be removed when they join another org.
 *
 * All of these must hold:
 * - it is not onboarded;
 * - this user is its only member, as owner (a workspace someone else also
 *   belongs to is never removed on one member's behalf);
 * - nothing has been set up in it yet: no tickets, knowledge base sources or
 *   articles, integrations, connected Discord servers or GitHub repositories;
 * - it has no paid billing behind it. The card-free trial started at terms
 *   acceptance is a subscription row with no payment-provider customer or
 *   subscription, and goes with the org. A workspace that has a
 *   payment-provider customer or subscription is kept, so nothing is left
 *   billing against a workspace that no longer exists.
 *
 * Locks the org row first, so nothing can be added to it between this check
 * and the delete that follows in the same transaction: every org-scoped
 * insert takes a key-share lock on the org row through its foreign key.
 */
export async function isDisposableStarterOrg(tx: Tx, orgId: number, userId: number): Promise<boolean> {
  const [org] = await tx
    .select({ onboardedAt: orgs.onboardedAt })
    .from(orgs)
    .where(eq(orgs.id, orgId))
    .for('update')
  if (!org || org.onboardedAt) return false

  const members = await tx
    .select({ userId: memberships.userId, role: memberships.role })
    .from(memberships)
    .where(eq(memberships.orgId, orgId))
  if (members.length !== 1 || members[0].userId !== userId || members[0].role !== 'owner') return false

  const billing = await tx
    .select({
      stripeCustomerId: subscriptions.stripeCustomerId,
      stripeSubscriptionId: subscriptions.stripeSubscriptionId,
    })
    .from(subscriptions)
    .where(eq(subscriptions.orgId, orgId))
  if (billing.some((b) => b.stripeCustomerId || b.stripeSubscriptionId)) return false

  const [content] = await tx
    .select({
      present: sql<boolean>`(
        EXISTS (SELECT 1 FROM ${tickets} WHERE org_id = ${orgId})
        OR EXISTS (SELECT 1 FROM ${kbSources} WHERE org_id = ${orgId})
        OR EXISTS (SELECT 1 FROM ${kbArticles} WHERE org_id = ${orgId})
        OR EXISTS (SELECT 1 FROM ${integrations} WHERE org_id = ${orgId})
        OR EXISTS (SELECT 1 FROM ${discordGuilds} WHERE org_id = ${orgId})
        OR EXISTS (SELECT 1 FROM ${githubRepos} WHERE org_id = ${orgId})
      )`,
    })
    .from(orgs)
    .where(eq(orgs.id, orgId))
  return content?.present === false
}

export interface JoinFromInvitationResult {
  /** False when the user already belonged to the org; nothing else changed. */
  joined: boolean
  /** The starter workspace removed as part of joining, if any. */
  removedOrgId: number | null
}

/**
 * Accepts an invitation as one unit of work: the membership in the invited
 * org, the invitation marked accepted, and, when the person is leaving the
 * untouched starter workspace sign-in created for them, that workspace with
 * all of its rows (including its trial subscription). Either all of it
 * happens or none of it does, so a failure can never leave someone without
 * the workspace they were in and not yet in the one they joined.
 *
 * A user who is already a member keeps their existing membership and role;
 * the invitation is still marked accepted so it leaves the pending list, and
 * nothing is removed.
 */
export async function joinOrgFromInvitation(input: {
  userId: number
  orgId: number
  role: string
  token: string
  /** The org the person's session was on before accepting, or null when it must not be considered for removal. */
  previousOrgId: number | null
}): Promise<JoinFromInvitationResult> {
  const { userId, orgId, role, token, previousOrgId } = input
  return getDb().transaction(async (tx) => {
    const joined = await addMember(userId, orgId, role, tx)
    await acceptInvitation(token, tx)
    if (!joined) return { joined: false, removedOrgId: null }

    if (previousOrgId === null || previousOrgId === orgId) {
      return { joined: true, removedOrgId: null }
    }
    if (!(await isDisposableStarterOrg(tx, previousOrgId, userId))) {
      return { joined: true, removedOrgId: null }
    }
    await deleteOrgWithDependents(tx, previousOrgId)
    return { joined: true, removedOrgId: previousOrgId }
  })
}

export async function isMember(userId: number, orgId: number): Promise<boolean> {
  const [row] = await getDb()
    .select({ id: memberships.id })
    .from(memberships)
    .where(and(eq(memberships.userId, userId), eq(memberships.orgId, orgId)))
    .limit(1)
  return !!row
}
