'use server'

import { z } from 'zod'
import { refresh } from 'next/cache'
import {
  updateTicketStatus,
  addTicketReply,
  recordAnswerLoopsReply,
  claimAIDraftTransition,
  finishAIDraftSend,
  restoreAIDraftClaim,
} from '@/lib/db/queries/tickets'
import { postReply, postReplyToGithub } from '@/lib/channels/post-reply'
import { notPostedMessage, queuedMessage, refusedAgainMessage, unconfirmedMessage } from '@/lib/channels/not-posted'
import { confirmedMessageId, REJECTED, UNKNOWN, type SendResult } from '@/lib/channels/send-result'
import { getTicketById } from '@/lib/db/queries/tickets'
import { requireOrgAccess } from '@/lib/auth/org'
import { logger } from '@/lib/logger'
import { handOverRefusedReply, handOverUnconfirmedAnswer } from '@/lib/tickets/unconfirmed-answer'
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
): Promise<SendResult> {
  if (ticket.source_platform === 'github') return postReplyToGithub(ticket, content, orgId)
  // MCP tickets have no live channel to post into — source_channel_id holds
  // the synthetic messageId from create_ticket, which would otherwise look
  // "present" and trigger a doomed live API call.
  if (ticket.source_platform === 'mcp') return REJECTED
  const channelId = ticket.source_thread_id ?? ticket.source_channel_id
  if (!channelId) return REJECTED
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
): Promise<{ error?: string; notice?: string } | null> {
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

  const result = await sendReply(ticket, message, orgId).catch((err) => {
    logger.warn('failed to post reply', { module: 'actions/tickets', platform: ticket.source_platform, error: err })
    return UNKNOWN
  })
  const postedId = confirmedMessageId(result)

  // Saved either way, so staff keep what they wrote; if it never reached the
  // person, or nobody can tell, say so rather than showing it as sent.
  await addTicketReply(ticketId, staffName, content, postedId ?? undefined)

  refresh()
  if (result.outcome === 'queued') return { notice: queuedMessage(ticket.source_platform) }
  const notPosted = result.outcome === 'unknown'
    ? unconfirmedMessage(ticket.source_platform)
    : notPostedMessage(ticket.source_platform, postedId)
  return notPosted ? { error: notPosted } : null
}

const UpdateDraftSchema = z.object({
  ticketId: z.coerce.number(),
  action: z.enum(['approve', 'override', 'edit', 'confirm_posted', 'confirm_approved', 'confirm_rejected', 'post_again']),
  newDraft: z.string().optional(),
})

// An answer a person approved or edited and sent is still answerLoops's answer
// to the customer, so it joins the ticket's conversation like an auto-posted
// one. Best-effort: the reply has already gone out. There is no message id when
// a person confirmed the reply themselves.
async function keepPostedAnswer(ticketId: number, text: string, messageId?: string): Promise<void> {
  await recordAnswerLoopsReply(ticketId, text, { messageId }).catch((err) => {
    logger.warn('could not keep the posted answer in the ticket conversation', { module: 'actions/tickets', ticketId, error: err })
  })
}

// A draft a person can still act on: posted and awaiting review, or held for a
// person. Anything else was already handled, or is being sent right now.
const ACTIONABLE_DRAFT_STATUSES = ['posted', 'needs_human'] as const
const ALREADY_HANDLED = 'A teammate already handled this draft. Refresh to see the latest.'

type ClaimedDraft = NonNullable<Awaited<ReturnType<typeof claimAIDraftTransition>>>

// Undoes a claim whose reply was not posted. What the person wrote is kept as
// the draft, so they can send it again. If the customer has no answer and
// nobody has been told, the ticket is handed to the team here: the automatic
// answer failed while this send was running, or this send claimed the draft
// before the AI finished scoring it, so the AI left it alone.
async function putDraftBack({ ticket, previous, answerPosted }: ClaimedDraft, sendingSince: Date, orgId: number) {
  // The customer has the earlier text from an automatic reply, but not this
  // edit, so 'posted' would be wrong above it. The team isn't notified: the
  // customer does have an answer.
  const unsentEdit = answerPosted && ticket.ai_draft !== previous.draft
  const restored = await restoreAIDraftClaim(ticket.id, orgId, sendingSince, {
    ...previous,
    draft: ticket.ai_draft,
    status: unsentEdit ? 'needs_human' : previous.status,
  })
  if (!restored) return
  try {
    if (await handOverUnconfirmedAnswer(ticket.id, orgId, ticket.org_ticket_number)) return
    if (previous.status === 'posted' && !answerPosted) await handOverRefusedReply(ticket.id, orgId, ticket.org_ticket_number)
  } catch (err) {
    logger.warn('could not hand a ticket whose reply was not posted to the team', { module: 'actions/tickets', ticketId: ticket.id, error: err })
  }
}

// What to say when the send ended but the ticket couldn't be updated. The draft
// stays 'sending' and turns into 'unconfirmed' by itself after the cutoff, so
// it is never left looking handled.
const NOT_SAVED: Record<SendResult['outcome'], string> = {
  sent: "The reply was posted, but this ticket couldn't be updated. Don't send it again: in two minutes, refresh and choose It was posted.",
  rejected: "The reply was not posted, and this ticket couldn't be updated. In two minutes, refresh and choose Post it again.",
  queued: "The reply is waiting for a moderator, but this ticket couldn't be updated. Don't send it again. Once the moderator has decided, refresh. If they approved it, choose It was posted.",
  unknown: "We couldn't confirm the reply was posted, and this ticket couldn't be updated. In two minutes, refresh, then check the conversation before sending it again.",
}

/**
 * Sends a draft claimed as 'sending' and records how that ended: approved when
 * the platform confirmed it, put back when it refused, queued when it waits for
 * a moderator, and unconfirmed when nobody can tell. `text` is what joins the conversation, `message` what the
 * customer is sent. Returns whether it was posted, with an error for staff when
 * something needs their attention.
 */
async function sendClaimedDraft(claimed: ClaimedDraft, sendingSince: Date, message: string, text: string, orgId: number): Promise<{ posted: boolean; error?: string }> {
  const { ticket } = claimed
  const platform = ticket.source_platform
  const result = await sendReply(ticket, message, orgId).catch((err) => {
    logger.warn('failed to post draft', { module: 'actions/tickets', platform, error: err })
    return UNKNOWN
  })

  try {
    if (result.outcome === 'sent') {
      // Only the current attempt adds the answer to the conversation, so a send
      // that outlived the cutoff can't add it next to a person's own decision.
      const current = await finishAIDraftSend(ticket.id, orgId, sendingSince, 'approved')
      if (current) await keepPostedAnswer(ticket.id, text, result.messageId)
      return { posted: true }
    }
    if (result.outcome === 'queued') {
      // Not an error, and nothing is posted yet: the ticket shows it as waiting.
      await finishAIDraftSend(ticket.id, orgId, sendingSince, 'queued')
      return { posted: false }
    }
    if (result.outcome === 'unknown') {
      await finishAIDraftSend(ticket.id, orgId, sendingSince, 'unconfirmed')
      return { posted: false, error: unconfirmedMessage(platform) }
    }
    const notPosted = notPostedMessage(platform, null)
    // An agent's ticket has nowhere to post: the approved draft is the reply.
    if (!notPosted) await finishAIDraftSend(ticket.id, orgId, sendingSince, 'approved')
    else await putDraftBack(claimed, sendingSince, orgId)
    return { posted: false, error: (notPosted && claimed.previous.status === 'unconfirmed' ? refusedAgainMessage(platform) : notPosted) ?? undefined }
  } catch (err) {
    logger.error('could not record how sending a draft ended', { module: 'actions/tickets', orgId, ticketId: ticket.id, outcome: result.outcome, error: err })
    return { posted: result.outcome === 'sent', error: NOT_SAVED[result.outcome] }
  }
}

// Which statuses each action may start from, and where its claim leaves the draft.
// A queued draft can be settled either way once a moderator has decided, but
// never sent again from here: that would queue a second copy.
const DRAFT_ACTIONS = {
  approve: { from: ACTIONABLE_DRAFT_STATUSES, to: 'sending' },
  edit: { from: ACTIONABLE_DRAFT_STATUSES, to: 'sending' },
  override: { from: ACTIONABLE_DRAFT_STATUSES, to: 'overridden' },
  post_again: { from: ['unconfirmed'], to: 'sending' },
  confirm_posted: { from: ['unconfirmed'], to: 'approved' },
  // A held reply has its own two, so It was posted or Dismiss on a page opened
  // earlier can't settle one a moderator hasn't decided on.
  confirm_approved: { from: ['queued'], to: 'approved' },
  confirm_rejected: { from: ['queued'], to: 'overridden' },
} as const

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

  // Each action claims the draft before anything is sent, so two people acting
  // on the same draft (one on a stale screen) cannot both go through.
  if (action === 'edit' && !newDraft) return null
  const { from, to } = DRAFT_ACTIONS[action]
  const claimed = await claimAIDraftTransition(ticketId, orgId, from, to, action === 'edit' ? newDraft : undefined)
  if (!claimed) return { error: ALREADY_HANDLED }

  // The draft used from here on is the one the claim saw, not the earlier read,
  // which a teammate may have edited since.
  const draft = claimed.ticket.ai_draft
  let error: string | undefined
  // Set when this approval posted the org's first approved AI answer and the
  // person may be asked to star the repository (self-hosted installs only).
  let prompt: PromptMoment | null = null

  if (action === 'confirm_posted' || action === 'confirm_approved') {
    if (draft) await keepPostedAnswer(ticketId, draft)
  } else if (claimed.sendingSince) {
    if (draft && !(action === 'approve' && claimed.answerPosted)) {
      // An approved draft goes out as it is, on every platform, matching how an
      // automatic answer looks to the customer. An edited one keeps the label
      // each platform has always shown for it.
      const message = action !== 'edit' || ticket.source_platform === 'github'
        ? draft
        : ticket.source_platform === 'google_chat'
          ? `[Updated AI Answer]\n${draft}`
          : `**[Updated AI Answer]**\n${draft}`
      const sent = await sendClaimedDraft(claimed, claimed.sendingSince, message, draft, orgId)
      error = sent.error
      if (sent.posted && action === 'approve') {
        prompt = await firstAnswerPrompt({ userId: access.userId, orgId, role: access.role })
      }
    } else {
      // Nothing to send: there is no draft, or the customer already has it from
      // an automatic reply. Approving only settles it.
      await finishAIDraftSend(ticketId, orgId, claimed.sendingSince, 'approved')
    }
  }

  refresh()
  if (error) return { error }
  return prompt ? { prompt } : null
}
