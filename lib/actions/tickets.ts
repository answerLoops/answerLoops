'use server'

import { z } from 'zod'
import { refresh } from 'next/cache'
import {
  updateTicketStatus,
  addTicketReply,
  recordAnswerLoopsReply,
  claimAIDraftTransition,
  restoreAIDraftClaim,
} from '@/lib/db/queries/tickets'
import { postReply, postReplyToGithub } from '@/lib/channels/post-reply'
import { notPostedMessage } from '@/lib/channels/not-posted'
import { getTicketById } from '@/lib/db/queries/tickets'
import { requireOrgAccess } from '@/lib/auth/org'
import { logger } from '@/lib/logger'
import { handOverUnconfirmedAnswer } from '@/lib/tickets/unconfirmed-answer'
import { firstAnswerPrompt } from '@/lib/self-host-prompts/server'
import type { PromptMoment } from '@/lib/self-host-prompts/moments'

// Single per-platform dispatch for every reply this file sends — the manual
// staff reply box, and both the approve/edit draft actions. Previously each
// had its own hand-rolled (and differently incomplete — e.g. approve only
// ever sent for GitHub) switch; this replaces all three with the same
// shared module lib/ai/agent.ts's auto-deflect path already uses.
async function sendReply(
  ticket: NonNullable<Awaited<ReturnType<typeof getTicketById>>>,
  content: string,
  orgId: number
): Promise<string | null> {
  if (ticket.source_platform === 'github') return postReplyToGithub(ticket, content, orgId)
  // MCP tickets have no live channel to post into — source_channel_id holds
  // the synthetic messageId from create_ticket, which would otherwise look
  // "present" and trigger a doomed live API call.
  if (ticket.source_platform === 'mcp') return null
  const channelId = ticket.source_thread_id ?? ticket.source_channel_id
  if (!channelId) return null
  return postReply(
    channelId,
    content,
    orgId,
    ticket.source_platform,
    ticket.id,
    ticket.source_channel_id ?? undefined, // slackChannelId — the real channel, separate from channelId above when in a thread
    ticket.source_thread_id ?? undefined,  // slackThreadTs
    // No thread yet: reply under the customer's own message (Slack, Discord).
    ticket.source_thread_id ? undefined : (ticket.source_message_id ?? undefined)
  )
}

const UpdateStatusSchema = z.object({
  ticketId: z.coerce.number(),
  status: z.enum(['open', 'in_progress', 'resolved', 'closed', 'duplicate']),
  staffName: z.string().max(100).optional(),
  resolutionNotes: z.string().optional(),
})

export async function updateTicketStatusAction(
  _prevState: unknown,
  formData: FormData
): Promise<{ error?: string } | null> {
  const parsed = UpdateStatusSchema.safeParse(Object.fromEntries(formData))
  if (!parsed.success) {
    return { error: parsed.error.flatten().fieldErrors.status?.[0] ?? 'Invalid input' }
  }

  const { ticketId, status, resolutionNotes } = parsed.data

  const access = await requireOrgAccess()
  if (!access.ok) return { error: access.error }
  const orgId = access.orgId
  const staffName = staffNameFor(parsed.data.staffName, access.userName)
  const owned = await getTicketById(ticketId, orgId)
  if (!owned) return { error: 'Ticket not found' }

  try {
    await updateTicketStatus(ticketId, status, staffName, resolutionNotes)
  } catch (err) {
    logger.error('failed to update ticket status', { module: 'actions/tickets', orgId, error: err })
    return { error: 'Could not update the ticket. Try again.' }
  }

  refresh()
  return null
}

/**
 * Who a status change or reply is credited to. The forms no longer ask, so it
 * is the signed-in person's name; an explicit name (an API caller, say) wins.
 */
function staffNameFor(provided: string | undefined, userName: string | null): string {
  return provided?.trim() || userName || 'Support team'
}

const PostReplySchema = z.object({
  ticketId: z.coerce.number(),
  staffName: z.string().max(100).optional(),
  content: z.string().min(1).max(2000),
})

export async function postReplyAction(
  _prevState: unknown,
  formData: FormData
): Promise<{ error?: string } | null> {
  const parsed = PostReplySchema.safeParse(Object.fromEntries(formData))
  if (!parsed.success) {
    return { error: 'Invalid input' }
  }

  const { ticketId, content } = parsed.data
  const access = await requireOrgAccess()
  if (!access.ok) return { error: access.error }
  const orgId = access.orgId
  const staffName = staffNameFor(parsed.data.staffName, access.userName)
  const ticket = await getTicketById(ticketId, orgId)
  if (!ticket) return { error: 'Ticket not found' }

  // Message format differs slightly per platform, matching what each one
  // looked like before this dispatch was unified — preserved intentionally.
  const message = ticket.source_platform === 'github'
    ? `**[${staffName}]:** ${content}`
    : ticket.source_platform === 'google_chat'
      ? `[Response from ${staffName}]: ${content}`
      : `**[Response from ${staffName}]:** ${content}`

  const postedMessageId = await sendReply(ticket, message, orgId).catch((err) => {
    logger.warn('failed to post reply', { module: 'actions/tickets', platform: ticket.source_platform, error: err })
    return null
  })

  // Saved either way, so staff keep what they wrote; if it never reached the
  // person, say so rather than showing it as sent.
  await addTicketReply(ticketId, staffName, content, postedMessageId ?? undefined)

  refresh()
  const notPosted = notPostedMessage(ticket.source_platform, postedMessageId)
  return notPosted ? { error: notPosted } : null
}

const UpdateDraftSchema = z.object({
  ticketId: z.coerce.number(),
  action: z.enum(['approve', 'override', 'edit']),
  newDraft: z.string().optional(),
})

// An answer a person approved or edited and sent is still answerLoops's answer
// to the customer, so it joins the ticket's conversation like an auto-posted
// one. Best-effort: the reply has already gone out.
async function keepPostedAnswer(ticketId: number, text: string, postedMessageId: string | null): Promise<void> {
  if (!postedMessageId) return
  await recordAnswerLoopsReply(ticketId, text, { messageId: postedMessageId }).catch((err) => {
    logger.warn('could not keep the posted answer in the ticket conversation', { module: 'actions/tickets', ticketId, error: err })
  })
}

// A draft a person can still act on: posted and awaiting review, or held for a
// person. Anything else (approved, dismissed) was already handled.
const ACTIONABLE_DRAFT_STATUSES = ['posted', 'needs_human'] as const
const ALREADY_HANDLED = 'A teammate already handled this draft. Refresh to see the latest.'

// Undoes a claim whose reply was not posted. If the automatic answer to the same
// question failed while this send was running, nobody has been told yet, so the
// ticket is handed to the team here.
async function putDraftBack(claimed: NonNullable<Awaited<ReturnType<typeof claimAIDraftTransition>>>, orgId: number) {
  const { ticket, previous } = claimed
  const restored = await restoreAIDraftClaim(ticket.id, orgId, 'approved', previous)
  if (!restored) return
  await handOverUnconfirmedAnswer(ticket.id, orgId, ticket.org_ticket_number).catch((err) => {
    logger.warn('could not hand an unconfirmed automatic answer to the team', { module: 'actions/tickets', ticketId: ticket.id, error: err })
  })
}

export async function updateAIDraftAction(
  _prevState: unknown,
  formData: FormData
): Promise<{ error?: string; prompt?: PromptMoment } | null> {
  const parsed = UpdateDraftSchema.safeParse(Object.fromEntries(formData))
  if (!parsed.success) return { error: 'Invalid input' }

  const { ticketId, action, newDraft } = parsed.data
  const access = await requireOrgAccess()
  if (!access.ok) return { error: access.error }
  const orgId = access.orgId
  const ticket = await getTicketById(ticketId, orgId)
  if (!ticket) return { error: 'Ticket not found' }

  let notPosted: string | null = null
  // Set when this approval posted the org's first approved AI answer and the
  // person may be asked to star the repository (self-hosted installs only).
  let prompt: PromptMoment | null = null

  // Each action claims the draft before anything is sent, so two people acting
  // on the same draft (one on a stale screen) cannot both go through.
  if (action === 'edit' && !newDraft) return null
  const claimed = await claimAIDraftTransition(
    ticketId,
    orgId,
    ACTIONABLE_DRAFT_STATUSES,
    action === 'override' ? 'overridden' : 'approved',
    action === 'edit' ? newDraft : undefined
  )
  if (!claimed) return { error: ALREADY_HANDLED }

  if (action === 'approve') {
    // Post the approved draft to every platform, not just GitHub — this was
    // previously GitHub-only, silently sending nothing everywhere else.
    // Posted as-is (no "[Approved]" wrapper), matching how an auto-deflected
    // answer looks to the customer — an approved draft and an auto-answer
    // should read identically on the other end. The draft sent is the one the
    // claim saw, not the earlier read, which a teammate may have edited since.
    const draft = claimed.ticket.ai_draft
    if (draft) {
      const postedMessageId = await sendReply(claimed.ticket, draft, orgId).catch((err) => {
        logger.warn('failed to post approved draft', { module: 'actions/tickets', platform: ticket.source_platform, error: err })
        return null
      })
      await keepPostedAnswer(ticketId, draft, postedMessageId)
      notPosted = notPostedMessage(ticket.source_platform, postedMessageId)
      if (notPosted) await putDraftBack(claimed, orgId)
      if (postedMessageId && !notPosted) {
        prompt = await firstAnswerPrompt({ userId: access.userId, orgId, role: access.role })
      }
    }
  } else if (action === 'edit' && newDraft) {
    // Message format differs slightly per platform, matching what each one
    // looked like before this dispatch was unified — preserved intentionally.
    const message = ticket.source_platform === 'github'
      ? newDraft
      : ticket.source_platform === 'google_chat'
        ? `[Updated AI Answer]\n${newDraft}`
        : `**[Updated AI Answer]**\n${newDraft}`
    const postedMessageId = await sendReply(claimed.ticket, message, orgId).catch((err) => {
      logger.warn('failed to post edited draft', { module: 'actions/tickets', platform: ticket.source_platform, error: err })
      return null
    })
    await keepPostedAnswer(ticketId, newDraft, postedMessageId)
    notPosted = notPostedMessage(ticket.source_platform, postedMessageId)
    if (notPosted) await putDraftBack(claimed, orgId)
  }

  refresh()
  if (notPosted) return { error: notPosted }
  return prompt ? { prompt } : null
}
