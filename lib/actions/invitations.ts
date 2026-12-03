'use server'

import crypto from 'crypto'
import { z } from 'zod'
import { eq, and } from 'drizzle-orm'
import { redirect } from 'next/navigation'
import { refresh } from 'next/cache'
import { Resend } from 'resend'
import { auth, unstable_update } from '@/auth'
import { requireOrgAccess } from '@/lib/auth/org'
import { getDb } from '@/lib/db/drizzle'
import { users, orgs, memberships, DEFAULT_ORG_ID } from '@/lib/db/schema'
import {
  createInvitation,
  getInvitationByToken,
  revokeInvitation,
} from '@/lib/db/queries/invitations'
import { isMember, joinOrgFromInvitation, removeMember } from '@/lib/db/queries/members'
import { rateLimitShared } from '@/lib/ratelimit'
import { sanitizeSubject } from '@/lib/email/headers'

const INVITE_TTL_DAYS = 7

// [rate-limit key, invites allowed, window]
const INVITE_LIMITS: [string, number, number][] = [
  ['invite-org-hour', 20, 60 * 60_000],
  ['invite-org-day', 60, 24 * 60 * 60_000],
]

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

const InviteSchema = z.object({
  email: z.string().email('Valid email required'),
  role: z.enum(['admin', 'member']).default('member'),
})

export async function sendInviteAction(
  _prevState: unknown,
  formData: FormData
): Promise<{ error?: string; inviteUrl?: string } | null> {
  const access = await requireOrgAccess(['owner', 'admin'])
  if (!access.ok) return { error: access.error }
  const { orgId, userId } = access

  const parsed = InviteSchema.safeParse(Object.fromEntries(formData))
  if (!parsed.success) return { error: parsed.error.issues[0].message }

  const { email, role } = parsed.data

  // Owner-only: granting the admin role.
  if (role === 'admin' && access.role !== 'owner') {
    return { error: 'Only an owner can invite an admin.' }
  }

  const db = getDb()

  const [existingUser] = await db.select({ id: users.id }).from(users).where(eq(users.email, email)).limit(1)
  if (existingUser && await isMember(existingUser.id, orgId)) {
    return { error: 'This person is already a member of your workspace.' }
  }

  // A workspace's invites are paced, per hour and per day.
  for (const [key, max, windowMs] of INVITE_LIMITS) {
    const limit = await rateLimitShared(`${key}:${orgId}`, max, windowMs)
    if (!limit.ok) {
      const mins = Math.max(1, Math.ceil(limit.retryAfterMs / 60_000))
      const wait = mins >= 90 ? `${Math.ceil(mins / 60)} hours` : `${mins} minute${mins === 1 ? '' : 's'}`
      return { error: `Too many invites for now. Try again in ${wait}.` }
    }
  }

  const token = crypto.randomBytes(32).toString('hex')
  const expiresAt = new Date(Date.now() + INVITE_TTL_DAYS * 24 * 60 * 60 * 1000).toISOString()

  await createInvitation({ orgId, email, role, token, invitedBy: userId, expiresAt })

  const baseUrl = process.env.AUTH_URL ?? process.env.NEXTAUTH_URL ?? 'http://localhost:3000'
  const inviteUrl = `${baseUrl}/invite/${token}`

  if (process.env.RESEND_API_KEY) {
    const resend = new Resend(process.env.RESEND_API_KEY)
    const [org] = await db.select({ name: orgs.name }).from(orgs).where(eq(orgs.id, orgId)).limit(1)
    const [inviter] = await db
      .select({ name: users.name, email: users.email })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1)
    const rawOrgName = org?.name ?? 'a workspace'
    const rawInviterName = inviter?.name ?? inviter?.email ?? 'Someone'
    const orgName = escapeHtml(rawOrgName)
    const inviterName = escapeHtml(rawInviterName)
    const fromAddress = process.env.RESEND_FROM ?? 'invites@yourdomain.com'

    await resend.emails.send({
      from: fromAddress,
      to: email,
      subject: sanitizeSubject(`${rawInviterName} invited you to ${rawOrgName}`),
      html: `
        <div style="font-family:sans-serif;max-width:480px;margin:0 auto;padding:32px 24px">
          <h2 style="font-size:20px;font-weight:600;color:#111827;margin-bottom:8px">
            You're invited to join ${orgName}
          </h2>
          <p style="color:#6b7280;font-size:14px;margin-bottom:24px">
            ${inviterName} has invited you to join their workspace on answerLoops as a <strong>${role}</strong>.
            This invite expires in ${INVITE_TTL_DAYS} days.
          </p>
          <a href="${inviteUrl}"
             style="display:inline-block;background:#4f46e5;color:#fff;font-size:14px;font-weight:500;padding:10px 20px;border-radius:8px;text-decoration:none">
            Accept invitation
          </a>
          <p style="color:#9ca3af;font-size:12px;margin-top:24px">
            Or copy this link: ${inviteUrl}
          </p>
        </div>
      `,
    })
  }

  refresh()
  return { inviteUrl }
}

export async function revokeInviteAction(
  _prevState: unknown,
  formData: FormData
): Promise<{ error?: string } | null> {
  const access = await requireOrgAccess(['owner', 'admin'])
  if (!access.ok) return { error: access.error }
  const { orgId } = access

  const id = Number(formData.get('id'))
  if (!id) return { error: 'Missing invite ID' }

  await revokeInvitation(id, orgId)
  refresh()
  return null
}

export async function acceptInviteAction(token: string): Promise<void> {
  const session = await auth()
  if (!session?.user) redirect(`/login?callbackUrl=/invite/${token}`)

  const invite = await getInvitationByToken(token)
  if (!invite || invite.accepted_at) {
    redirect(`/invite/${token}?error=invalid`)
  }

  if (invite.expires_at < new Date().toISOString()) {
    redirect(`/invite/${token}?error=expired`)
  }

  // The invite page already blocks this case before showing the Accept
  // button (app/invite/[token]/page.tsx) — this is defense-in-depth against
  // a direct form POST to a stale-cached page. Whoever is signed in when
  // this action runs must be the actual invited email, not just whoever
  // happens to be logged in on this browser: a shared browser can already
  // have a valid session for a completely different account (e.g. the org
  // owner testing the flow), and without this check that account would
  // silently consume someone else's invite under its own identity —
  // confirmed live, this exact scenario.
  if (session.user.email?.toLowerCase() !== invite.email.toLowerCase()) {
    redirect(`/invite/${token}?error=email_mismatch&email=${encodeURIComponent(invite.email)}`)
  }

  const userId = Number(session.user.id)

  // One transaction: the membership, the invitation marked accepted, and the
  // removal of the person's untouched starter workspace if they are leaving
  // one (see joinOrgFromInvitation). The membership insert is idempotent on
  // (user, org), so following the link twice, or in two tabs at once, ends
  // with one membership.
  //
  // Someone who follows an invite link while already a member of that org
  // (re-clicking an old link, testing the flow as the org's own owner) has
  // nothing left to join, but the invitation is still marked accepted so it
  // does not stay in Pending Invites with no membership to explain it. Their
  // session and existing workspaces are left as they are.
  const { joined } = await joinOrgFromInvitation({
    userId,
    orgId: invite.org_id,
    role: invite.role,
    token,
    // The default org is never treated as a disposable starter org.
    previousOrgId: session.orgId != null && session.orgId !== DEFAULT_ORG_ID ? session.orgId : null,
  })
  if (!joined) redirect('/dashboard')

  // After the commit, so the membership check behind the session update
  // (resolveOrgIdForSessionUpdate) sees the new row.
  await unstable_update({ orgId: invite.org_id })
  redirect('/dashboard')
}

export async function transferOwnershipAction(
  _prevState: unknown,
  formData: FormData
): Promise<{ error?: string } | null> {
  const access = await requireOrgAccess(['owner'])
  if (!access.ok) return { error: access.error }
  const { orgId, userId: currentUserId } = access

  const targetMembershipId = Number(formData.get('membershipId'))
  const targetUserId = Number(formData.get('userId'))
  if (!targetMembershipId || !targetUserId) return { error: 'Missing target member.' }
  if (targetUserId === currentUserId) return { error: "Can't transfer to yourself." }

  const db = getDb()

  const [currentMembership] = await db
    .select({ id: memberships.id, role: memberships.role })
    .from(memberships)
    .where(and(eq(memberships.userId, currentUserId), eq(memberships.orgId, orgId)))
    .limit(1)
  if (currentMembership?.role !== 'owner') return { error: 'Only owners can transfer ownership.' }

  const [target] = await db
    .select({ role: memberships.role })
    .from(memberships)
    .where(and(eq(memberships.id, targetMembershipId), eq(memberships.orgId, orgId)))
    .limit(1)
  if (!target) return { error: 'Member not found.' }

  await db.transaction(async (tx) => {
    await tx
      .update(memberships)
      .set({ role: 'member' })
      .where(and(eq(memberships.id, currentMembership.id), eq(memberships.orgId, orgId)))
    await tx
      .update(memberships)
      .set({ role: 'owner' })
      .where(and(eq(memberships.id, targetMembershipId), eq(memberships.orgId, orgId)))
  })

  refresh()
  return null
}

export async function removeMemberAction(
  _prevState: unknown,
  formData: FormData
): Promise<{ error?: string } | null> {
  const access = await requireOrgAccess(['owner', 'admin'])
  if (!access.ok) return { error: access.error }
  const { orgId, userId: currentUserId } = access

  const membershipId = Number(formData.get('membershipId'))
  if (!Number.isInteger(membershipId) || membershipId < 1) return { error: 'Member not found.' }

  const db = getDb()
  const [target] = await db
    .select({ role: memberships.role, userId: memberships.userId })
    .from(memberships)
    .where(and(eq(memberships.id, membershipId), eq(memberships.orgId, orgId)))
    .limit(1)
  if (!target) return { error: 'Member not found.' }

  // The target comes from the membership row, not the submitted userId field.
  if (target.userId === currentUserId) return { error: "You can't remove yourself." }
  if (target.role === 'owner') return { error: 'Owners cannot be removed.' }
  if (target.role === 'admin' && access.role !== 'owner') {
    return { error: 'Only an owner can remove an admin.' }
  }

  // By (user, org) rather than by the submitted membership id, so every row
  // that grants this person access to the org goes.
  await removeMember(target.userId, orgId)

  refresh()
  return null
}
