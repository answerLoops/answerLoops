import { and, eq, notInArray } from 'drizzle-orm'
import { getDb } from '../drizzle'
import { memberships, orgs } from '../schema'
import { DIGEST_ADMIN_ROLES } from '@/lib/digest/recipients'
import type { DigestDays, DigestSchedule } from '@/lib/digest/schedule'

/**
 * Reads and writes for the daily email settings (lib/actions/digest.ts).
 *
 * Every function takes the workspace id and matches on it, so a write can only
 * reach rows of that workspace, even when the same person belongs to several.
 * The caller checks who may make the change. The writes return whether a row
 * was updated, so a caller can tell a person who left from a saved change.
 */

export interface MembershipDigestState {
  role: string
  digestApproved: boolean
  digestOptedOut: boolean
}

/** The workspace's send schedule, or null when the workspace does not exist. */
export async function getDigestSchedule(orgId: number): Promise<DigestSchedule | null> {
  const [row] = await getDb()
    .select({ timeZone: orgs.digestTimeZone, hour: orgs.digestHour, days: orgs.digestDays })
    .from(orgs)
    .where(eq(orgs.id, orgId))
    .limit(1)
  if (!row) return null
  // digest_days is limited to the DigestDays values by a CHECK constraint (migration 0104).
  return { timeZone: row.timeZone, hour: row.hour, days: row.days as DigestDays }
}

/** Saves a validated schedule on this workspace's row. */
export async function updateDigestSchedule(orgId: number, schedule: DigestSchedule): Promise<boolean> {
  const updated = await getDb()
    .update(orgs)
    .set({ digestTimeZone: schedule.timeZone, digestHour: schedule.hour, digestDays: schedule.days })
    .where(eq(orgs.id, orgId))
    .returning({ id: orgs.id })
  return updated.length > 0
}

/** A person's role and daily email flags in this workspace, or null when they are not in it. */
export async function getMembershipDigestState(orgId: number, userId: number): Promise<MembershipDigestState | null> {
  const [row] = await getDb()
    .select({
      role: memberships.role,
      digestApproved: memberships.digestApproved,
      digestOptedOut: memberships.digestOptedOut,
    })
    .from(memberships)
    .where(and(eq(memberships.orgId, orgId), eq(memberships.userId, userId)))
    .limit(1)
  return row ?? null
}

/**
 * Adds a member to the daily email, or takes them off it. Owner and admin rows
 * are never matched: they get the email by role, so the flag means nothing for
 * them, and matching on the role here means a promotion between the caller's
 * check and this write cannot set it either.
 */
export async function setMemberDigestApproved(orgId: number, userId: number, approved: boolean): Promise<boolean> {
  const updated = await getDb()
    .update(memberships)
    .set({ digestApproved: approved })
    .where(
      and(
        eq(memberships.orgId, orgId),
        eq(memberships.userId, userId),
        notInArray(memberships.role, [...DIGEST_ADMIN_ROLES])
      )
    )
    .returning({ id: memberships.id })
  return updated.length > 0
}

/** Turns the daily email off (or back on) for one person in one workspace. */
export async function setMyDigestOptOut(orgId: number, userId: number, optedOut: boolean): Promise<boolean> {
  const updated = await getDb()
    .update(memberships)
    .set({ digestOptedOut: optedOut })
    .where(and(eq(memberships.orgId, orgId), eq(memberships.userId, userId)))
    .returning({ id: memberships.id })
  return updated.length > 0
}
