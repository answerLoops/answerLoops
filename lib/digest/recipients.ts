/**
 * Who receives a workspace's daily email.
 *
 * Owners and admins get it by default. A member gets it once an admin adds
 * them (`memberships.digest_approved`). Anyone can turn it off for themselves
 * (`memberships.digest_opted_out`), and that wins over their role and over the
 * approval. A role the app does not know is treated like a member.
 *
 * The database lookups apply the same rule in SQL, read only current
 * membership rows of a workspace that has not been deleted, and skip anyone
 * without a usable email. A deleted workspace keeps its memberships during the
 * grace period, but the rest of the app treats it as gone, so it gets no email. The sender calls
 * `isStillDigestRecipient` right before each send, so someone who left or
 * opted out after the run was built gets nothing.
 */

import { and, asc, eq, inArray, isNull, or, sql } from 'drizzle-orm'
import { getDb } from '@/lib/db/drizzle'
import { memberships, orgs, users } from '@/lib/db/schema'

type Db = ReturnType<typeof getDb>
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]
/** The default connection or an open transaction on it. */
export type DbOrTx = Db | Tx

/** Roles that receive the daily email without an admin adding them. */
export const DIGEST_ADMIN_ROLES = ['owner', 'admin'] as const

export type DigestRecipientKind = 'admin' | 'member'

export interface DigestRecipient {
  userId: number
  email: string
  kind: DigestRecipientKind
}

function isAdminRole(role: string): boolean {
  return (DIGEST_ADMIN_ROLES as readonly string[]).includes(role)
}

export function isDigestRecipient(m: { role: string; digestApproved: boolean; digestOptedOut: boolean }): boolean {
  return (isAdminRole(m.role) || m.digestApproved) && !m.digestOptedOut
}

/** Which footer a recipient gets: owners and admins, or members an admin added. */
export function recipientKind(role: string): DigestRecipientKind {
  return isAdminRole(role) ? 'admin' : 'member'
}

/**
 * The SQL form of isDigestRecipient, plus a non-blank email on the joined user
 * and a workspace that has not been deleted. Needs users and orgs joined.
 */
const eligible = and(
  isNull(orgs.deletedAt),
  or(inArray(memberships.role, [...DIGEST_ADMIN_ROLES]), eq(memberships.digestApproved, true)),
  eq(memberships.digestOptedOut, false),
  sql`btrim(${users.email}) <> ''`
)

/**
 * Everyone in the workspace who should get today's email, in the order they
 * joined (membership created_at, then id). The email is returned trimmed.
 */
export async function getDigestRecipients(orgId: number, db: DbOrTx = getDb()): Promise<DigestRecipient[]> {
  const rows = await db
    .select({ userId: users.id, email: users.email, role: memberships.role })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .innerJoin(orgs, eq(orgs.id, memberships.orgId))
    .where(and(eq(memberships.orgId, orgId), eligible))
    .orderBy(asc(memberships.createdAt), asc(memberships.id))

  return rows.map((row) => ({
    userId: row.userId,
    // Non-null and non-blank: the WHERE clause excludes the rest.
    email: (row.email ?? '').trim(),
    kind: recipientKind(row.role),
  }))
}

/** Whether this user still gets the workspace's email, by the same rule as getDigestRecipients. */
export async function isStillDigestRecipient(orgId: number, userId: number, db: DbOrTx = getDb()): Promise<boolean> {
  const [row] = await db
    .select({ id: memberships.id })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .innerJoin(orgs, eq(orgs.id, memberships.orgId))
    .where(and(eq(memberships.orgId, orgId), eq(memberships.userId, userId), eligible))
    .limit(1)
  return row !== undefined
}

/**
 * This user as a recipient of the workspace's email right now, or null when
 * they no longer get it. Same rule as getDigestRecipients, in one query, so
 * the sender checks eligibility and reads the address and footer kind
 * together.
 */
export async function getDigestRecipient(
  orgId: number,
  userId: number,
  db: DbOrTx = getDb()
): Promise<DigestRecipient | null> {
  const [row] = await db
    .select({ userId: users.id, email: users.email, role: memberships.role })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .innerJoin(orgs, eq(orgs.id, memberships.orgId))
    .where(and(eq(memberships.orgId, orgId), eq(memberships.userId, userId), eligible))
    .limit(1)
  if (!row) return null
  return { userId: row.userId, email: (row.email ?? '').trim(), kind: recipientKind(row.role) }
}
