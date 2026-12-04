'use server'

import { refresh } from 'next/cache'
import { requireOrgAccess } from '@/lib/auth/org'
import {
  getDigestSchedule,
  getMembershipDigestState,
  setMemberDigestApproved,
  setMyDigestOptOut,
  updateDigestSchedule,
} from '@/lib/db/queries/digest-settings'
import { DIGEST_ADMIN_ROLES } from '@/lib/digest/recipients'
import { DIGEST_TIME_ZONES, validateDigestSchedule, type DigestSchedule } from '@/lib/digest/schedule'
import { logger } from '@/lib/logger'

/**
 * The daily email settings: when it goes out (Settings, General) and who gets
 * it (Settings, Team). Any member can read them. Owners and admins set the
 * schedule and add members to the email. Anyone can turn it off for
 * themselves. Every write is scoped to the session's workspace.
 *
 * Server actions can be called directly by anyone with a session, so the
 * arguments are checked here at runtime, not only by their TypeScript types.
 */

const MOD = 'actions/digest'

export type DigestActionResult = { ok: boolean; error?: string }

const NOT_MANAGER = 'Only owners and admins can change the daily email.'
const NOT_IN_WORKSPACE = 'That person is not in this workspace.'
const ALREADY_RECEIVES = 'Owners and admins get it already.'
const INVALID_INPUT = 'Something went wrong with that change. Reload the page and try again.'
const SAVE_FAILED = 'Could not save the daily email settings. Try again.'

function canManageDigest(role: string): boolean {
  return (DIGEST_ADMIN_ROLES as readonly string[]).includes(role)
}

function isUserId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

export async function getDigestScheduleAction(): Promise<{
  schedule: DigestSchedule
  canManage: boolean
  timeZones: string[]
  me: { userId: number; role: string; digestApproved: boolean; digestOptedOut: boolean }
} | null> {
  const access = await requireOrgAccess()
  if (!access.ok) return null

  const [schedule, me] = await Promise.all([
    getDigestSchedule(access.orgId),
    getMembershipDigestState(access.orgId, access.userId),
  ])
  if (!schedule || !me) return null

  return {
    schedule,
    canManage: canManageDigest(access.role),
    timeZones: DIGEST_TIME_ZONES,
    me: { userId: access.userId, role: me.role, digestApproved: me.digestApproved, digestOptedOut: me.digestOptedOut },
  }
}

export async function updateDigestScheduleAction(_prev: unknown, form: FormData): Promise<DigestActionResult> {
  const access = await requireOrgAccess()
  if (!access.ok) return { ok: false, error: access.error }
  if (!canManageDigest(access.role)) return { ok: false, error: NOT_MANAGER }

  if (!(form instanceof FormData)) return { ok: false, error: INVALID_INPUT }
  const parsed = validateDigestSchedule({
    timeZone: form.get('timeZone'),
    hour: form.get('hour'),
    days: form.get('days'),
  })
  if (!parsed.ok) return { ok: false, error: parsed.error }

  try {
    if (!(await updateDigestSchedule(access.orgId, parsed.value))) return { ok: false, error: SAVE_FAILED }
  } catch (err) {
    logger.error('failed to save the daily email schedule', { module: MOD, orgId: access.orgId, error: err })
    return { ok: false, error: SAVE_FAILED }
  }

  refresh()
  return { ok: true }
}

export async function setMemberDigestApprovedAction(userId: number, approved: boolean): Promise<DigestActionResult> {
  const access = await requireOrgAccess()
  if (!access.ok) return { ok: false, error: access.error }
  if (!canManageDigest(access.role)) return { ok: false, error: NOT_MANAGER }

  if (!isUserId(userId) || typeof approved !== 'boolean') return { ok: false, error: INVALID_INPUT }

  try {
    const target = await getMembershipDigestState(access.orgId, userId)
    if (!target) return { ok: false, error: NOT_IN_WORKSPACE }
    if (canManageDigest(target.role)) return { ok: false, error: ALREADY_RECEIVES }

    // False when the person left, or became an owner or admin, after the read above.
    if (!(await setMemberDigestApproved(access.orgId, userId, approved))) {
      return { ok: false, error: NOT_IN_WORKSPACE }
    }
  } catch (err) {
    logger.error('failed to change the daily email approval for a member', { module: MOD, orgId: access.orgId, error: err })
    return { ok: false, error: SAVE_FAILED }
  }

  refresh()
  return { ok: true }
}

export async function setMyDigestOptOutAction(optedOut: boolean): Promise<DigestActionResult> {
  const access = await requireOrgAccess()
  if (!access.ok) return { ok: false, error: access.error }

  if (typeof optedOut !== 'boolean') return { ok: false, error: INVALID_INPUT }

  try {
    if (!(await setMyDigestOptOut(access.orgId, access.userId, optedOut))) return { ok: false, error: SAVE_FAILED }
  } catch (err) {
    logger.error('failed to change a daily email opt-out', { module: MOD, orgId: access.orgId, error: err })
    return { ok: false, error: SAVE_FAILED }
  }

  refresh()
  return { ok: true }
}
