import { eq, and, inArray, desc, isNull, isNotNull, lt, or, sql, countDistinct } from 'drizzle-orm'
import { getDb } from '../drizzle'
import { emailMessages } from '../schema'

export type EmailMessageStatus =
  | 'received'
  | 'processed'
  | 'rejected_spam'
  | 'rejected_loop'
  | 'rejected_filter'
  | 'sent'
  | 'bounced'
  | 'delivery_failed'

interface EmailMessage {
  id: number
  org_id: number
  direction: 'in' | 'out'
  rfc_message_id: string
  provider_message_id: string | null
  in_reply_to: string | null
  references: string | null
  ticket_id: number | null
  from_addr: string | null
  to_addr: string | null
  subject: string | null
  spam_verdict: string | null
  status: EmailMessageStatus
  claimed_at: string | null
  automated: boolean
  created_at: string
}

function toEmailMessage(row: typeof emailMessages.$inferSelect): EmailMessage {
  return {
    id: row.id,
    org_id: row.orgId,
    direction: row.direction as 'in' | 'out',
    rfc_message_id: row.rfcMessageId,
    provider_message_id: row.providerMessageId,
    in_reply_to: row.inReplyTo,
    references: row.references,
    ticket_id: row.ticketId,
    from_addr: row.fromAddr,
    to_addr: row.toAddr,
    subject: row.subject,
    spam_verdict: row.spamVerdict,
    status: row.status as EmailMessageStatus,
    claimed_at: row.claimedAt,
    automated: row.automated,
    created_at: row.createdAt,
  }
}

/**
 * How long one webhook delivery may hold an inbound message before another
 * delivery of the same message can take it over. Longer than processing ever
 * takes, so two deliveries never work on one message at the same time.
 */
export const INBOUND_CLAIM_TTL_MS = 5 * 60 * 1000

/**
 * Idempotency gate: claim the inbound message, keyed on its RFC Message-ID,
 * for this webhook delivery. Returns the row to process, or null when the
 * message must not be processed again by this delivery.
 *
 * A message seen for the first time is inserted and claimed. A message
 * already recorded is only handed back when it is still 'received' (it was
 * never fully processed) and nobody holds it: its claim was released after a
 * failure, or the delivery that claimed it stopped more than
 * INBOUND_CLAIM_TTL_MS ago. Anything else (finished, rejected, or being
 * worked on right now) returns null, so a provider retry of a finished
 * message never creates a second ticket.
 */
export async function claimInboundEmail(input: {
  orgId: number
  rfcMessageId: string
  inReplyTo?: string | null
  references?: string | null
  fromAddr?: string | null
  toAddr?: string | null
  subject?: string | null
  spamVerdict?: string | null
  rawPayload?: unknown
}, now: Date = new Date()): Promise<EmailMessage | null> {
  const claimedAt = now.toISOString()
  const staleBefore = new Date(now.getTime() - INBOUND_CLAIM_TTL_MS).toISOString()
  const [row] = await getDb()
    .insert(emailMessages)
    .values({
      orgId: input.orgId,
      direction: 'in',
      rfcMessageId: input.rfcMessageId,
      inReplyTo: input.inReplyTo ?? null,
      references: input.references ?? null,
      fromAddr: input.fromAddr ?? null,
      toAddr: input.toAddr ?? null,
      subject: input.subject ?? null,
      spamVerdict: input.spamVerdict ?? null,
      status: 'received',
      rawPayload: input.rawPayload ?? null,
      claimedAt,
    })
    .onConflictDoUpdate({
      target: [emailMessages.orgId, emailMessages.rfcMessageId],
      set: { claimedAt },
      setWhere: and(
        eq(emailMessages.direction, 'in'),
        eq(emailMessages.status, 'received'),
        or(isNull(emailMessages.claimedAt), lt(emailMessages.claimedAt, staleBefore)),
      ),
    })
    .returning()
  return row ? toEmailMessage(row) : null
}

/**
 * Give up this delivery's claim on an inbound message that failed part way,
 * so the provider's retry can process it straight away. A message that was
 * already finished is left alone.
 */
export async function releaseInboundEmail(id: number): Promise<void> {
  await getDb()
    .update(emailMessages)
    .set({ claimedAt: null })
    .where(and(eq(emailMessages.id, id), eq(emailMessages.status, 'received')))
}

export async function recordOutboundEmail(input: {
  orgId: number
  rfcMessageId: string
  providerMessageId?: string | null
  inReplyTo?: string | null
  references?: string | null
  ticketId?: number | null
  fromAddr?: string | null
  toAddr?: string | null
  subject?: string | null
  /** True when answerLoops sent this by itself rather than a team member sending or approving it. */
  automated?: boolean
}): Promise<void> {
  await getDb()
    .insert(emailMessages)
    .values({
      orgId: input.orgId,
      direction: 'out',
      rfcMessageId: input.rfcMessageId,
      providerMessageId: input.providerMessageId ?? null,
      inReplyTo: input.inReplyTo ?? null,
      references: input.references ?? null,
      ticketId: input.ticketId ?? null,
      fromAddr: input.fromAddr ?? null,
      toAddr: input.toAddr ?? null,
      subject: input.subject ?? null,
      status: 'sent',
      automated: input.automated ?? false,
    })
    .onConflictDoNothing({ target: [emailMessages.orgId, emailMessages.rfcMessageId] })
}

/** Delivery-status webhooks reference Resend's own id — update by that, not our RFC id. */
export async function markStatusByProviderMessageId(
  providerMessageId: string,
  status: EmailMessageStatus
): Promise<void> {
  await getDb()
    .update(emailMessages)
    .set({ status })
    .where(eq(emailMessages.providerMessageId, providerMessageId))
}

export async function updateEmailMessageStatus(
  id: number,
  status: EmailMessageStatus
): Promise<void> {
  await getDb().update(emailMessages).set({ status }).where(eq(emailMessages.id, id))
}

export async function setEmailMessageTicket(id: number, ticketId: number): Promise<void> {
  await getDb().update(emailMessages).set({ ticketId }).where(eq(emailMessages.id, id))
}

/**
 * Threading resolution: given the Message-IDs a reply claims to be responding
 * to (its In-Reply-To plus every id in its References chain), find the ticket
 * of any message we've seen with one of those ids — in either direction.
 * Org-scoped: a Message-ID from another org's thread must never match. Rows
 * with no ticket (a rejected message, or one that never finished) are skipped,
 * so they can't hide an older message in the same thread that has one.
 */
export async function findTicketByMessageIds(
  messageIds: string[],
  orgId: number
): Promise<number | null> {
  const ids = messageIds.filter(Boolean)
  if (ids.length === 0) return null
  const [row] = await getDb()
    .select({ ticketId: emailMessages.ticketId })
    .from(emailMessages)
    .where(
      and(
        inArray(emailMessages.rfcMessageId, ids),
        eq(emailMessages.orgId, orgId),
        isNotNull(emailMessages.ticketId)
      )
    )
    .orderBy(desc(emailMessages.createdAt))
    .limit(1)
  return row?.ticketId ?? null
}

/** Latest inbound row for a ticket — supplies subject + Message-ID chain for replies. */
export async function getLatestInboundForTicket(
  ticketId: number,
  orgId: number
): Promise<EmailMessage | null> {
  const [row] = await getDb()
    .select()
    .from(emailMessages)
    .where(
      and(
        eq(emailMessages.ticketId, ticketId),
        eq(emailMessages.orgId, orgId),
        eq(emailMessages.direction, 'in')
      )
    )
    .orderBy(desc(emailMessages.createdAt))
    .limit(1)
  return row ? toEmailMessage(row) : null
}

/** All messages linked to a ticket (ticket detail: follow-ups, delivery state, attachments). */
export async function getEmailMessagesForTicket(
  ticketId: number,
  orgId: number
): Promise<EmailMessage[]> {
  const rows = await getDb()
    .select()
    .from(emailMessages)
    .where(and(eq(emailMessages.ticketId, ticketId), eq(emailMessages.orgId, orgId)))
    .orderBy(desc(emailMessages.createdAt))
  return rows.map(toEmailMessage)
}

/**
 * Count how many of a sender's emails answerLoops answered automatically
 * since a point in time: the backstop for a mail loop that slips past header
 * detection. A loop opens a new ticket on every round, so this counts tickets
 * with an automated reply, not messages: an answer and the rating prompt that
 * follows it on the same ticket count once. Replies a team member sent or
 * approved don't count, so a busy conversation with your team never trips it.
 */
export async function countRecentAutomatedRepliesTo(
  orgId: number,
  toAddr: string,
  sinceIso: string
): Promise<number> {
  // created_at is text written by the database's now()::text
  // ("2026-12-03 20:15:02.1+00"), not ISO, so it is compared as a timestamp:
  // compared as text, the space sorts before ISO's "T" and same-day rows
  // would never count.
  const [row] = await getDb()
    .select({ tickets: countDistinct(emailMessages.ticketId) })
    .from(emailMessages)
    .where(
      and(
        eq(emailMessages.orgId, orgId),
        eq(emailMessages.direction, 'out'),
        eq(emailMessages.automated, true),
        eq(emailMessages.toAddr, toAddr),
        sql`${emailMessages.createdAt}::timestamptz >= ${sinceIso}::timestamptz`
      )
    )
  return Number(row?.tickets ?? 0)
}
