import { eq, and, or, inArray, notInArray, sql, asc, desc, lt, ne, isNotNull, isNull, gt, gte, getTableColumns, type SQL } from 'drizzle-orm'
import { isSourcePlatform } from '@/lib/tickets/platform-label'
import { slaAnyBreachedSql } from '@/lib/sla/breach-sql'
import { parseSlaDeadline } from '@/lib/sla/deadline'
import { ticketActivityMessage } from '@/lib/tickets/activity'
import { currentDraftStatus, ACTED_ON_STATUSES } from '@/lib/tickets/draft-delivery'
import { getDb } from '../drizzle'
import { forgetArticleReviewStateCounts } from './kb-list-counts-cache'
import { lockTicketActivity } from '../locks'
import {
  tickets,
  ticketReplies,
  ticketEvents,
  aiAssessments,
  orgs,
  notifications,
  ticketEmbeddings,
  ticketLinks,
  ticketFeedback,
  answerMessages,
  csatMessages,
  csatRatings,
  kbArticles,
} from '../schema'
import type { Ticket, TicketStatus, CreateTicketInput, TicketFilters, TicketReply, TicketReplyRole, TicketEvent, AIDraftSkipReason, SourcePlatform, ChannelActivityCount } from '@/types'

function toTicket(row: typeof tickets.$inferSelect): Ticket {
  return {
    id: row.id,
    org_ticket_number: row.orgTicketNumber,
    source_message_id: row.sourceMessageId,
    discord_guild_id: row.discordGuildId,
    source_channel_id: row.sourceChannelId,
    source_thread_id: row.sourceThreadId,
    source_author_id: row.sourceAuthorId,
    source_author_name: row.sourceAuthorName,
    discord_deleted_at: row.discordDeletedAt ?? null,
    source_url: row.sourceUrl ?? null,
    source_platform: (row.sourcePlatform ?? 'discord') as Ticket['source_platform'],
    content: row.content,
    category: row.category as Ticket['category'],
    severity_score: row.severityScore,
    ai_summary: row.aiSummary,
    ai_suggested_priority: row.aiSuggestedPriority as Ticket['ai_suggested_priority'],
    ai_draft: row.aiDraft,
    ai_draft_status: currentDraftStatus(row.aiDraftStatus, row.aiDraftSendingStartedAt ?? null),
    ai_draft_skip_reason: (row.aiDraftSkipReason ?? null) as Ticket['ai_draft_skip_reason'],
    ai_draft_posted_at: row.aiDraftPostedAt,
    priority: row.priority as Ticket['priority'],
    status: row.status as Ticket['status'],
    resolution_notes: row.resolutionNotes,
    sla_response_deadline: row.slaResponseDeadline,
    sla_resolve_deadline: row.slaResolveDeadline,
    sla_response_met: row.slaResponseMet as Ticket['sla_response_met'],
    sla_resolve_met: row.slaResolveMet as Ticket['sla_resolve_met'],
    first_response_at: row.firstResponseAt,
    resolved_at: row.resolvedAt,
    created_at: row.createdAt,
    updated_at: row.updatedAt,
    last_activity_at: row.lastActivityAt.toISOString(),
    last_customer_reply_at: row.lastCustomerReplyAt?.toISOString() ?? null,
    last_seen_at: row.lastSeenAt?.toISOString() ?? null,
  }
}

function toReply(row: typeof ticketReplies.$inferSelect): TicketReply {
  return {
    id: row.id,
    ticket_id: row.ticketId,
    staff_name: row.staffName,
    content: row.content,
    discord_msg_id: row.discordMsgId,
    author_role: row.authorRole as TicketReplyRole,
    source_message_id: row.sourceMessageId,
    created_at: row.createdAt,
  }
}

function toEvent(row: typeof ticketEvents.$inferSelect): TicketEvent {
  return {
    id: row.id,
    ticket_id: row.ticketId,
    event_type: row.eventType,
    old_value: row.oldValue,
    new_value: row.newValue,
    actor: row.actor,
    created_at: row.createdAt,
  }
}

/**
 * Atomically assigns the next per-org ticket number. Race-safe on its own —
 * a single UPDATE...RETURNING is serialized by Postgres's row-level lock on
 * the org row, so two concurrent ticket creations for the same org can
 * never be handed the same number, no separate advisory lock needed.
 */
async function getNextOrgTicketNumber(orgId: number): Promise<number> {
  const [row] = await getDb()
    .update(orgs)
    .set({ nextTicketNumber: sql`${orgs.nextTicketNumber} + 1` })
    .where(eq(orgs.id, orgId))
    .returning({ next: orgs.nextTicketNumber })
  // A zero-row UPDATE (orgId doesn't exist — e.g. a caller resolved the
  // wrong or an unprovisioned org id) previously crashed here with an
  // opaque "Cannot read properties of undefined (reading 'next')", which
  // cost real time tracing back to "which org is missing" during a
  // production incident. Fail with that answer directly.
  if (!row) throw new Error(`getNextOrgTicketNumber: no org found with id ${orgId}`)
  return row.next - 1
}

export async function createTicket(input: CreateTicketInput, orgId: number): Promise<Ticket> {
  const db = getDb()
  const orgTicketNumber = await getNextOrgTicketNumber(orgId)
  const [row] = await db
    .insert(tickets)
    .values({
      orgId,
      orgTicketNumber,
      sourceMessageId: input.source_message_id ?? null,
      discordGuildId: input.discord_guild_id ?? null,
      sourceChannelId: input.source_channel_id ?? null,
      sourceThreadId: input.source_thread_id ?? null,
      sourceAuthorId: input.source_author_id ?? null,
      sourceAuthorName: input.source_author_name ?? null,
      sourceUrl: input.source_url ?? null,
      sourcePlatform: input.source_platform ?? 'discord',
      content: input.content,
      category: input.category ?? null,
      severityScore: input.severity_score ?? null,
      aiSummary: input.ai_summary ?? null,
      aiSuggestedPriority: input.ai_suggested_priority ?? null,
      priority: input.priority,
      slaResponseDeadline: input.sla_response_deadline ?? null,
      slaResolveDeadline: input.sla_resolve_deadline ?? null,
      lastActivityAt: new Date(),
    })
    .returning()

  await db.insert(ticketEvents).values({ ticketId: row.id, eventType: 'created', actor: 'system' })

  return toTicket(row)
}

// Corrects a ticket's triage fields once real AI classification finishes —
// used by the ingest pipeline, which now creates tickets with an untriaged
// placeholder synchronously (to ack inbound webhooks fast: Discord/Slack
// require a sub-few-second response, and Google Chat's client shows a
// "not responding" placeholder the moment its own timeout fires) and runs
// the actual triage LLM call afterward in the background.
export async function updateTicketTriage(
  id: number,
  triage: {
    category: Ticket['category']
    severity_score: number
    ai_summary: string
    ai_suggested_priority: Ticket['ai_suggested_priority']
    priority: Ticket['priority']
    sla_response_deadline?: string | null
    sla_resolve_deadline?: string | null
  }
): Promise<void> {
  await getDb()
    .update(tickets)
    .set({
      category: triage.category,
      severityScore: triage.severity_score,
      aiSummary: triage.ai_summary,
      aiSuggestedPriority: triage.ai_suggested_priority,
      priority: triage.priority,
      slaResponseDeadline: triage.sla_response_deadline ?? null,
      slaResolveDeadline: triage.sla_resolve_deadline ?? null,
      updatedAt: new Date().toISOString(),
    })
    .where(eq(tickets.id, id))
}

/**
 * Keyset cursor into the `getTickets` ordering — (sort key, id).
 * `created_at` alone isn't unique enough to seek on: two tickets can share a
 * timestamp, and seeking on it alone would silently skip or repeat rows
 * across a page boundary. `id` (serial, insertion-ordered) breaks every tie.
 */
interface TicketCursor {
  createdAt: string
  id: number
}

/** Opaque, URL-safe encoding of a TicketCursor — shared by the Agent API and the dashboard. */
export function encodeTicketCursor(cursor: TicketCursor): string {
  return Buffer.from(`${cursor.createdAt}|${cursor.id}`, 'utf8').toString('base64url')
}

/**
 * Returns `undefined` when the caller omitted a cursor (first page), `null`
 * when they sent one that doesn't decode to a valid cursor — callers
 * distinguish "no cursor" from "bad cursor" (e.g. lib/agent/core.ts's
 * parseEnumArg follows the same convention).
 */
export function decodeTicketCursor(value: unknown): TicketCursor | null | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || !value) return null
  let decoded: string
  try {
    decoded = Buffer.from(value, 'base64url').toString('utf8')
  } catch {
    return null
  }
  const sep = decoded.lastIndexOf('|')
  if (sep === -1) return null
  const createdAt = decoded.slice(0, sep)
  const id = Number(decoded.slice(sep + 1))
  if (!createdAt || !Number.isInteger(id)) return null
  return { createdAt, id }
}

export type TicketCardFilter = 'autoDeflected' | 'needsReview' | 'pendingDraft' | 'slaBreached' | 'pastTarget'

// The dashboard stat cards and the ticket list they link to must agree, so
// both are built from this one definition: the card counts the rows the list
// shows. Each condition is written against the tickets table. The daily
// email's "past target" line (lib/digest/lines.ts) counts with the same
// pastTarget condition its link opens.
//
// An automatic answer the channel never confirmed keeps auto_deflected = 1 (its
// usage was reserved before the send), so held_reason decides which card it is
// on: needs review, not auto-answered.
export const ticketCardConditions: Record<TicketCardFilter, SQL> = {
  autoDeflected: sql`${tickets.status} != 'duplicate' AND EXISTS (
    SELECT 1 FROM ai_assessments a
    WHERE a.ticket_id = ${tickets.id} AND a.auto_deflected = 1 AND COALESCE(a.held_reason, '') NOT IN ('send_unconfirmed', 'send_queued')
  )`,
  needsReview: sql`${tickets.status} = 'open' AND EXISTS (
    SELECT 1 FROM ai_assessments a
    WHERE a.ticket_id = ${tickets.id} AND (a.auto_deflected = 0 OR a.held_reason IN ('send_unconfirmed', 'send_queued'))
  )`,
  pendingDraft: sql`${tickets.status} = 'open' AND ${tickets.aiDraftStatus} = 'pending'`,
  // Breached is decided from the deadline as well as the met flags, because
  // the flags are only written when a new ticket arrives (lib/sla/breach-sql.ts).
  slaBreached: sql`${slaAnyBreachedSql} AND ${tickets.status} != 'duplicate'`,
  // Still unresolved and past its response or resolve target.
  pastTarget: sql`${tickets.status} IN ('open', 'in_progress') AND ${slaAnyBreachedSql}`,
}

async function countTicketsMatching(filter: TicketCardFilter, orgId: number): Promise<number> {
  const [row] = await getDb()
    .select({ n: sql<number>`COUNT(*)::int` })
    .from(tickets)
    .where(and(eq(tickets.orgId, orgId), ticketCardConditions[filter]))
  return row?.n ?? 0
}

// A ticket has activity the team hasn't seen while the customer's last message
// is newer than the team's last look at it. Tickets that never had a customer
// follow-up have none: a brand-new ticket is announced by its own notification.
const unseenActivityCondition = and(
  isNotNull(tickets.lastCustomerReplyAt),
  or(isNull(tickets.lastSeenAt), gt(tickets.lastCustomerReplyAt, tickets.lastSeenAt))
)!

/** Unseen activity whose latest customer reply is no newer than `cutoff`. */
function unseenActivityThrough(cutoff: SQL | string): SQL {
  return and(unseenActivityCondition, sql`${tickets.lastCustomerReplyAt} <= ${cutoff}::timestamptz`)!
}

/** The preview, total, channels, and visibility boundary come from the same statement snapshot. */
export async function getUnseenActivityTickets(orgId: number, limit = 8): Promise<{
  tickets: Ticket[]
  total: number
  channels: ChannelActivityCount[]
  snapshot?: string
}> {
  const cutoff = sql`statement_timestamp()`
  const condition = unseenActivityThrough(cutoff)
  const rows = await getDb()
    .select({
      ...getTableColumns(tickets),
      snapshot: sql<string>`to_char(${cutoff} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
        || '|' || pg_current_snapshot()::text`,
      total: sql<number>`count(*) OVER ()::int`,
      channels: sql<ChannelActivityCount[]>`coalesce(
        (
          SELECT json_agg(
            json_build_object('platform', c.source_platform, 'count', c.n)
            ORDER BY c.n DESC, c.source_platform ASC
          )
          FROM (
            SELECT ${tickets.sourcePlatform}, count(*)::int AS n
            FROM ${tickets}
            WHERE ${eq(tickets.orgId, orgId)} AND ${condition}
            GROUP BY ${tickets.sourcePlatform}
          ) c
        ),
        '[]'::json
      )`,
      // Keep the outer ticket ID qualified. Drizzle strips table names from
      // interpolated columns in a single-table SELECT projection.
      latestReply: sql<Ticket['latest_customer_reply']>`(
        SELECT json_build_object('author', r.staff_name, 'content', left(r.content, 300))
        FROM ticket_replies r
        WHERE r.ticket_id = tickets.id AND r.author_role = 'customer'
        ORDER BY r.id DESC
        LIMIT 1
      )`,
    })
    .from(tickets)
    .where(and(eq(tickets.orgId, orgId), condition))
    .orderBy(desc(tickets.lastCustomerReplyAt), desc(tickets.id))
    .limit(limit)
  return {
    tickets: rows.map((row) => ({ ...toTicket(row), latest_customer_reply: row.latestReply })),
    total: rows[0]?.total ?? 0,
    channels: (rows[0]?.channels ?? []) as ChannelActivityCount[],
    snapshot: rows[0]?.snapshot,
  }
}

/** Records that something happened on the conversation, without marking it as customer activity. */
async function touchTicketActivity(ticketId: number): Promise<void> {
  await getDb().update(tickets).set({ lastActivityAt: new Date() }).where(eq(tickets.id, ticketId))
}

/**
 * The team opened the ticket: its activity is now seen and its notifications
 * are read. Scoped by organization, so a ticket number from another workspace
 * changes nothing. Returns whether the ticket was found.
 */
export async function markTicketSeen(ticketId: number, orgId: number): Promise<boolean> {
  const db = getDb()
  const updated = await db
    .update(tickets)
    .set({ lastSeenAt: sql`greatest(clock_timestamp(), ${tickets.lastCustomerReplyAt})` })
    .where(and(eq(tickets.id, ticketId), eq(tickets.orgId, orgId)))
    .returning({ id: tickets.id })
  if (updated.length === 0) return false
  await db
    .update(notifications)
    .set({ read: 1 })
    .where(and(eq(notifications.ticketId, ticketId), eq(notifications.orgId, orgId), eq(notifications.read, 0)))
  return true
}

/** Return a ticket with a reply to the shared queue without resending alerts. */
export async function returnTicketToNewReplies(ticketNumber: number, orgId: number): Promise<boolean> {
  return getDb().transaction(async (tx) => {
    await lockTicketActivity(tx, orgId, 'shared')
    const updated = await tx.update(tickets)
      // Older bulk confirmations must not clear replies returned to the queue after their snapshot.
      .set({ lastSeenAt: null, lastCustomerReplyXid: sql`pg_current_xact_id()::text` })
      .where(and(
        eq(tickets.orgId, orgId),
        eq(tickets.orgTicketNumber, ticketNumber),
        isNotNull(tickets.lastCustomerReplyAt),
      ))
      .returning({ id: tickets.id })
    return updated.length > 0
  }, { isolationLevel: 'read committed' })
}

export async function markAllTicketsSeen(orgId: number, snapshot: string): Promise<number> {
  const [cutoff, visibility] = snapshot.split('|')
  return getDb().transaction(async (tx) => {
    // Wait before taking the UPDATE snapshot so it includes bell inserts
    // already published alongside their customer replies.
    await lockTicketActivity(tx, orgId, 'exclusive')
    // At READ COMMITTED the UPDATE rechecks eligibility after waiting for
    // another writer on the ticket. The saved transaction ID belongs to the
    // latest customer reply, even if another write changed the ticket since.
    const [row] = await tx.execute<{ count: number }>(sql`
      WITH seen AS (
        UPDATE ${tickets}
        SET last_seen_at = greatest(clock_timestamp(), ${tickets.lastCustomerReplyAt})
        WHERE ${eq(tickets.orgId, orgId)} AND ${unseenActivityThrough(cutoff)}
          AND (${tickets.lastCustomerReplyXid} IS NULL OR
            pg_visible_in_snapshot(${tickets.lastCustomerReplyXid}::xid8, ${visibility}::pg_snapshot))
        RETURNING id
      ), cleared AS (
        UPDATE ${notifications}
        SET read = 1
        WHERE ${eq(notifications.orgId, orgId)} AND ${eq(notifications.read, 0)}
          AND ${eq(notifications.type, 'ticket_activity')}
          AND ${notifications.ticketId} IN (SELECT id FROM seen)
      )
      SELECT count(*)::int AS count FROM seen
    `)
    return row.count
  }, { isolationLevel: 'read committed' })
}

export async function getTickets(
  filters: TicketFilters = {},
  orgId: number,
  limit?: number,
  cursor?: TicketCursor,
  includeActivityState = false
): Promise<Ticket[]> {
  const conditions = [eq(tickets.orgId, orgId)]
  if (filters.status) conditions.push(eq(tickets.status, filters.status))
  if (filters.priority) conditions.push(eq(tickets.priority, filters.priority))
  if (filters.category) conditions.push(eq(tickets.category, filters.category))
  if (filters.platform && isSourcePlatform(filters.platform)) conditions.push(eq(tickets.sourcePlatform, filters.platform))
  for (const filter of Object.keys(ticketCardConditions) as TicketCardFilter[]) {
    if (filters[filter]) conditions.push(ticketCardConditions[filter])
  }
  if (filters.newActivity) conditions.push(unseenActivityCondition)
  // Strictly after the cursor row in the active (sort key, id) ordering so a
  // page picks up exactly where the previous one stopped regardless of
  // inserts/deletes elsewhere in the table. The cursor's `createdAt` carries
  // the sort key: ticket creation, latest activity, or latest customer reply.
  const byActivity = filters.sort === 'activity'
  const byCustomerReply = byActivity && filters.newActivity === true
  const activityColumn = byCustomerReply ? tickets.lastCustomerReplyAt : tickets.lastActivityAt
  const oldestFirst = filters.sort === 'oldest'
  const cmp = oldestFirst ? gt : lt
  const dir = oldestFirst ? asc : desc
  if (cursor) {
    if (byActivity) {
      const date = byCustomerReply ? parseSlaDeadline(cursor.createdAt) : new Date(cursor.createdAt)
      if (date && !Number.isNaN(date.getTime())) {
        const at = byCustomerReply ? sql`${cursor.createdAt}::timestamptz` : date
        conditions.push(
          or(lt(activityColumn, at), and(eq(activityColumn, at), lt(tickets.id, cursor.id)))!
        )
      }
    } else {
      conditions.push(
        or(
          cmp(tickets.createdAt, cursor.createdAt),
          and(eq(tickets.createdAt, cursor.createdAt), cmp(tickets.id, cursor.id))
        )!
      )
    }
  }

  let query = getDb()
    .select({
      ...getTableColumns(tickets),
      ...(includeActivityState ? { hasNewActivity: sql<boolean>`coalesce(${unseenActivityCondition}, false)` } : {}),
      ...(byCustomerReply ? {
        replyCursor: sql<string>`to_char(${tickets.lastCustomerReplyAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
      } : {}),
    })
    .from(tickets)
    .where(and(...conditions))
    .orderBy(...(byActivity ? [desc(activityColumn), desc(tickets.id)] : [dir(tickets.createdAt), dir(tickets.id)]))
    .$dynamic()
  if (limit) query = query.limit(limit)

  const rows = await query
  return rows.map((row) => ({
    ...toTicket(row),
    ...(row.hasNewActivity === undefined ? {} : { has_new_activity: row.hasNewActivity }),
    ...(row.replyCursor ? { last_customer_reply_at: row.replyCursor } : {}),
  }))
}

export async function getTicketById(id: number, orgId: number): Promise<Ticket | null> {
  const [row] = await getDb()
    .select()
    .from(tickets)
    .where(and(eq(tickets.id, id), eq(tickets.orgId, orgId)))
    .limit(1)
  return row ? toTicket(row) : null
}

// The URL/UI-facing lookup — org_ticket_number is the number users actually
// see ("#14"), unique per org (not globally), unlike the internal serial id.
export async function getTicketByOrgTicketNumber(orgTicketNumber: number, orgId: number): Promise<Ticket | null> {
  const [row] = await getDb()
    .select()
    .from(tickets)
    .where(and(eq(tickets.orgTicketNumber, orgTicketNumber), eq(tickets.orgId, orgId)))
    .limit(1)
  return row ? toTicket(row) : null
}

// Internal helper for mutations that run after the caller has already verified
// org ownership (or that run in trusted system paths like the ingest pipeline).
async function getTicketByIdUnscoped(id: number): Promise<Ticket | null> {
  const [row] = await getDb()
    .select()
    .from(tickets)
    .where(eq(tickets.id, id))
    .limit(1)
  return row ? toTicket(row) : null
}

export async function getTicketBySourceMessageId(messageId: string, orgId: number): Promise<Ticket | null> {
  const [row] = await getDb()
    .select()
    .from(tickets)
    .where(and(eq(tickets.sourceMessageId, messageId), eq(tickets.orgId, orgId)))
    .limit(1)
  return row ? toTicket(row) : null
}

// Like getTicketBySourceMessageId, but also pins the source channel. Used for
// platforms whose message ids are only unique within one channel (Telegram's
// legacy un-namespaced ids), so an old ticket can still be recognised.
export async function getTicketBySourceMessageInChannel(
  messageId: string,
  channelId: string,
  orgId: number
): Promise<Ticket | null> {
  const [row] = await getDb()
    .select()
    .from(tickets)
    .where(and(
      eq(tickets.sourceMessageId, messageId),
      eq(tickets.sourceChannelId, channelId),
      eq(tickets.orgId, orgId)
    ))
    .limit(1)
  return row ? toTicket(row) : null
}

// A reply's threadId is the ORIGINAL message's own id — Slack's thread_ts
// and Discord's thread channel id both work this way. That means the
// match has to cover two different columns depending on which ticket this
// is: sourceThreadId only gets populated on a ticket whose OWN message
// was already inside a thread (a reply to a reply, or a Discord message
// posted straight into an existing thread channel) — but the common case,
// a reply to a fresh top-level message, has to match against that
// original message's sourceMessageId instead, since the root ticket's
// sourceThreadId was never set (the root message had no thread_ts of its
// own at the time it was first ingested). Matching only sourceThreadId
// silently missed every "first reply to a top-level message" — the most
// common case — even on the webhook path, which otherwise receives every
// reply correctly.
export async function getTicketByThreadId(threadId: string, orgId: number, platform: SourcePlatform): Promise<Ticket | null> {
  const db = getDb()
  // A reply to a message that was itself appended to a ticket (a reply to a
  // reply) carries that message's id, which only exists on the stored thread
  // message, so that is searched too. Scoped by org and by channel through the
  // ticket row: thread ids are only unique within one channel (a Circle post
  // and a Discourse topic can both be "55").
  const appendedTo = db
    .select({ ticketId: ticketReplies.ticketId })
    .from(ticketReplies)
    .where(eq(ticketReplies.sourceMessageId, threadId))
  const [row] = await db
    .select()
    .from(tickets)
    .where(and(
      or(
        eq(tickets.sourceThreadId, threadId),
        eq(tickets.sourceMessageId, threadId),
        inArray(tickets.id, appendedTo)
      ),
      eq(tickets.orgId, orgId),
      eq(tickets.sourcePlatform, platform)
    ))
    .orderBy(desc(tickets.createdAt))
    .limit(1)
  return row ? toTicket(row) : null
}

/**
 * Saves a drafted answer. Returns false, and changes nothing, once a person has
 * sent, approved or dismissed the current draft.
 */
export async function updateTicketAIDraft(id: number, draft: string): Promise<boolean> {
  const now = new Date().toISOString()
  const db = getDb()
  const saved = await db
    .update(tickets)
    .set({ aiDraft: draft, aiDraftStatus: 'posted', aiDraftPostedAt: now, updatedAt: now })
    .where(and(eq(tickets.id, id), notInArray(tickets.aiDraftStatus, [...ACTED_ON_STATUSES])))
    .returning({ id: tickets.id })
  if (saved.length === 0) return false

  await db.insert(ticketEvents).values({
    ticketId: id,
    eventType: 'ai_draft_posted',
    newValue: 'posted',
    actor: 'system',
  })
  return true
}

/**
 * Sets a ticket's AI draft status. `skipReason` records why a ticket went to a
 * person with no draft. An explicit reason is stored as given; otherwise the
 * stored reason is cleared when the status moves off needs_human, and kept
 * when it stays needs_human so a later status write cannot erase it.
 * Returns false, and changes nothing, once a person has sent, approved or
 * dismissed the draft.
 */
export async function updateTicketAIDraftStatus(
  id: number,
  status: string,
  newDraft?: string,
  skipReason?: AIDraftSkipReason
): Promise<boolean> {
  const saved = await getDb()
    .update(tickets)
    .set({
      aiDraftStatus: status,
      ...(newDraft !== undefined ? { aiDraft: newDraft } : {}),
      ...(skipReason !== undefined
        ? { aiDraftSkipReason: skipReason }
        : status !== 'needs_human'
          ? { aiDraftSkipReason: null }
          : {}),
      updatedAt: new Date().toISOString(),
    })
    .where(and(eq(tickets.id, id), notInArray(tickets.aiDraftStatus, [...ACTED_ON_STATUSES])))
    .returning({ id: tickets.id })
  return saved.length > 0
}

/** What a draft looked like before a person's action claimed it. */
export interface AIDraftSnapshot {
  status: string
  draft: string | null
  skipReason: string | null
}

/**
 * Claims a person's action on a ticket's AI draft. Approve, edit and dismiss
 * all start here, so two people acting on the same draft cannot both win: the
 * row is locked while its status is checked and changed, and the second caller
 * sees the first one's result and gets null.
 *
 * The change only happens while the draft is still in one of `fromStatuses`,
 * where a send older than the cutoff counts as 'unconfirmed'. Claiming it as
 * 'sending' starts a send attempt: `sendingSince` identifies it, and only
 * finishAIDraftSend or restoreAIDraftClaim called with the same value can end it.
 * Returns the ticket as claimed (with `newDraft` applied when given) and the
 * draft as it was before, which `restoreAIDraftClaim` needs to undo the claim.
 * Null always means "don't act": the ticket is gone, belongs to another org,
 * or a teammate already handled the draft.
 *
 * When the draft ends as 'approved', an automatic answer the platform held for
 * a moderator counts as answered from then on.
 *
 * `answerPosted` says whether the customer already has the draft, as it was
 * before this claim, from an automatic reply. It is read under the row lock,
 * which an automatic reply only lets go of once it is recorded, so one can't
 * finish in between.
 */
export async function claimAIDraftTransition(
  id: number,
  orgId: number,
  fromStatuses: readonly string[],
  toStatus: string,
  newDraft?: string
): Promise<{ ticket: Ticket; previous: AIDraftSnapshot; sendingSince: Date | null; answerPosted: boolean } | null> {
  return getDb().transaction(async (tx) => {
    const [current] = await tx
      .select()
      .from(tickets)
      .where(and(eq(tickets.id, id), eq(tickets.orgId, orgId)))
      .for('update')
    if (!current) return null
    const currentStatus = currentDraftStatus(current.aiDraftStatus, current.aiDraftSendingStartedAt)
    if (!fromStatuses.includes(currentStatus)) return null
    const sendingSince = toStatus === 'sending' ? new Date() : null

    const [row] = await tx
      .update(tickets)
      .set({
        aiDraftStatus: toStatus,
        aiDraftSendingStartedAt: sendingSince,
        ...(newDraft !== undefined ? { aiDraft: newDraft } : {}),
        ...(toStatus !== 'needs_human' ? { aiDraftSkipReason: null } : {}),
        updatedAt: new Date().toISOString(),
      })
      .where(eq(tickets.id, id))
      .returning()
    if (toStatus === 'approved') {
      await tx
        .update(aiAssessments)
        .set({ heldReason: null })
        .where(and(eq(aiAssessments.ticketId, id), eq(aiAssessments.heldReason, 'send_queued')))
    }
    // An automatic reply is only kept in the conversation once the channel
    // confirms it.
    const [posted] = sendingSince && current.aiDraft
      ? await tx
          .select({ id: ticketReplies.id })
          .from(ticketReplies)
          .where(and(eq(ticketReplies.ticketId, id), eq(ticketReplies.authorRole, 'ai'), eq(ticketReplies.content, current.aiDraft)))
          .limit(1)
      : []
    return {
      ticket: toTicket(row),
      previous: {
        status: currentStatus,
        draft: current.aiDraft,
        skipReason: current.aiDraftSkipReason,
      },
      sendingSince,
      answerPosted: posted !== undefined,
    }
  })
}

// The one send attempt that `sendingSince` identifies, while it is still running.
const sendAttempt = (id: number, orgId: number, sendingSince: Date) => and(
  eq(tickets.id, id),
  eq(tickets.orgId, orgId),
  eq(tickets.aiDraftStatus, 'sending'),
  eq(tickets.aiDraftSendingStartedAt, sendingSince)
)

/**
 * Records how a send ended. Returns false, and changes nothing, when this
 * attempt is no longer the current one: it outlived the cutoff and a person
 * has settled the draft or sent it again since.
 */
export async function finishAIDraftSend(
  id: number,
  orgId: number,
  sendingSince: Date,
  status: 'approved' | 'unconfirmed' | 'queued'
): Promise<boolean> {
  const rows = await getDb()
    .update(tickets)
    .set({ aiDraftStatus: status, aiDraftSendingStartedAt: null, updatedAt: new Date().toISOString() })
    .where(sendAttempt(id, orgId, sendingSince))
    .returning({ id: tickets.id })
  return rows.length > 0
}

/**
 * Undoes a claim whose reply never reached the customer, so the draft goes
 * back to where it was and a person can try again. Only applies to the send
 * attempt the claim started; if anyone has acted on the draft since, it is
 * left alone. Returns true when the draft was restored.
 */
export async function restoreAIDraftClaim(
  id: number,
  orgId: number,
  sendingSince: Date,
  previous: AIDraftSnapshot
): Promise<boolean> {
  const rows = await getDb()
    .update(tickets)
    .set({
      aiDraftStatus: previous.status,
      aiDraftSendingStartedAt: null,
      aiDraft: previous.draft,
      aiDraftSkipReason: previous.skipReason,
      updatedAt: new Date().toISOString(),
    })
    .where(sendAttempt(id, orgId, sendingSince))
    .returning({ id: tickets.id })
  return rows.length > 0
}

export async function updateTicketStatus(
  id: number,
  status: string,
  actor: string,
  resolutionNotes?: string
): Promise<void> {
  const ticket = await getTicketByIdUnscoped(id)
  if (!ticket) throw new Error('Ticket not found')

  const now = new Date().toISOString()
  const isFirstResponse = ticket.status === 'open' && status === 'in_progress'
  const isResolving = status === 'resolved' || status === 'closed'

  const update: Partial<typeof tickets.$inferInsert> = {
    status,
    updatedAt: now,
  }
  if (resolutionNotes) update.resolutionNotes = resolutionNotes
  if (isFirstResponse && !ticket.first_response_at) {
    update.firstResponseAt = now
    update.slaResponseMet =
      !ticket.sla_response_deadline || ticket.sla_response_deadline > now ? 1 : 0
  }
  if (isResolving) {
    update.resolvedAt = now
    update.slaResolveMet =
      !ticket.sla_resolve_deadline || ticket.sla_resolve_deadline > now ? 1 : 0
  }

  const db = getDb()
  await db.update(tickets).set(update).where(eq(tickets.id, id))
  await db.insert(ticketEvents).values({
    ticketId: id,
    eventType: 'status_changed',
    oldValue: ticket.status,
    newValue: status,
    actor,
  })
}

export async function addTicketReply(
  ticketId: number,
  staffName: string,
  content: string,
  discordMsgId?: string
): Promise<TicketReply> {
  const db = getDb()
  const [row] = await db
    .insert(ticketReplies)
    .values({ ticketId, staffName, content, discordMsgId: discordMsgId ?? null })
    .returning()
  await touchTicketActivity(ticketId)

  const ticket = await getTicketByIdUnscoped(ticketId)
  if (ticket && ticket.status === 'open') {
    await updateTicketStatus(ticketId, 'in_progress', staffName)
  }

  await db.insert(ticketEvents).values({
    ticketId,
    eventType: 'replied',
    newValue: content.slice(0, 100),
    actor: staffName,
  })

  return toReply(row)
}

export async function getTicketReplies(ticketId: number): Promise<TicketReply[]> {
  const rows = await getDb()
    .select()
    .from(ticketReplies)
    .where(eq(ticketReplies.ticketId, ticketId))
    .orderBy(ticketReplies.createdAt, ticketReplies.id)
  return rows.map(toReply)
}

export async function getTicketEvents(ticketId: number): Promise<TicketEvent[]> {
  const rows = await getDb()
    .select()
    .from(ticketEvents)
    .where(eq(ticketEvents.ticketId, ticketId))
    .orderBy(ticketEvents.createdAt)
  return rows.map(toEvent)
}

export async function getTicketStats(orgId: number) {
  const db = getDb()

  const [totRow] = await db
    .select({ n: sql<number>`COUNT(*)::int` })
    .from(tickets)
    .where(and(eq(tickets.orgId, orgId), ne(tickets.status, 'duplicate')))
  const [openRow] = await db
    .select({ n: sql<number>`COUNT(*)::int` })
    .from(tickets)
    .where(and(eq(tickets.orgId, orgId), eq(tickets.status, 'open')))
  const [inProgressRow] = await db
    .select({ n: sql<number>`COUNT(*)::int` })
    .from(tickets)
    .where(and(eq(tickets.orgId, orgId), eq(tickets.status, 'in_progress')))
  const [resolvedRow] = await db
    .select({ n: sql<number>`COUNT(*)::int` })
    .from(tickets)
    .where(and(eq(tickets.orgId, orgId), eq(tickets.status, 'resolved')))

  const [pastTarget, pendingDrafts, needsReview, autoDeflected] = await Promise.all([
    countTicketsMatching('pastTarget', orgId),
    countTicketsMatching('pendingDraft', orgId),
    countTicketsMatching('needsReview', orgId),
    countTicketsMatching('autoDeflected', orgId),
  ])

  return {
    total: totRow?.n ?? 0,
    open: openRow?.n ?? 0,
    inProgress: inProgressRow?.n ?? 0,
    resolved: resolvedRow?.n ?? 0,
    pastTarget,
    pendingDrafts,
    needsReview,
    autoDeflected,
  }
}

/** How many tickets the org has in each status, for the status tabs on the Tickets page. */
export async function getTicketStatusCounts(orgId: number): Promise<Record<TicketStatus, number>> {
  const rows = await getDb()
    .select({ status: tickets.status, n: sql<number>`COUNT(*)::int` })
    .from(tickets)
    .where(eq(tickets.orgId, orgId))
    .groupBy(tickets.status)
  const counts: Record<TicketStatus, number> = { open: 0, in_progress: 0, resolved: 0, closed: 0, duplicate: 0 }
  for (const row of rows) if (row.status in counts) counts[row.status as TicketStatus] = row.n
  return counts
}

export async function getSLABreachedTickets(orgId: number): Promise<Ticket[]> {
  const rows = await getDb().execute(sql`
    SELECT * FROM tickets
    WHERE ${slaAnyBreachedSql}
      AND status NOT IN ('resolved', 'closed', 'duplicate')
      AND org_id = ${orgId}
    ORDER BY created_at ASC
  `)
  return (rows as Record<string, unknown>[]).map((r) => r as unknown as Ticket)
}

// Safety net for GitHub issue #222: a ticket's after()-scheduled background
// job (embedding, AI draft, notifications) has been observed to silently
// never run for some messages under rapid concurrent ingestion — no error
// logged anywhere, no way to detect it at the call site. The sweep in
// bot/index.ts retries a ticket whose draft is still pending; the same sweep
// also retries a draft whose generation failed (an AI provider outage, say).
//
// Retries are bounded. A ticket is retried at most MAX_AI_DRAFT_RETRIES
// times, each retry waiting twice as long as the one before it
// (STUCK_DRAFT_THRESHOLD_MINUTES, then 2x, then 4x, measured from the
// previous claim), and only within 24 hours of the ticket arriving. When the
// retries are used up and the draft is still pending, the ticket goes to a
// person (needs_human, reason draft_failed) instead of staying "AI pending".

/** How long a draft may stay pending before the sweep retries it, in minutes. Later retries wait 2x, 4x, ... this. */
export const STUCK_DRAFT_THRESHOLD_MINUTES = 5
/** How many times the sweep retries a ticket's draft before handing the ticket to a person. */
export const MAX_AI_DRAFT_RETRIES = 3

// The wait since the previous claim has passed: thresholdMinutes * 2^attempts.
// A ticket never claimed (ai_draft_last_attempt_at is null) has nothing to
// wait on. Plain interval multiplication, not a named-argument function
// call: that combined with a bind parameter in the same argument position
// broke a query here in production (postgres.js mis-tokenizing it when
// building the query from this sql-tagged template). `n * interval '1
// minute'` has no equivalent ambiguity. ai_draft_attempts never exceeds
// MAX_AI_DRAFT_RETRIES, so the shift stays small.
function retryBackoffElapsed(thresholdMinutes: number): SQL {
  return sql`(ai_draft_last_attempt_at IS NULL
      OR ai_draft_last_attempt_at < now() - (${thresholdMinutes}::int * (1 << ai_draft_attempts) * interval '1 minute'))`
}

// Every condition a ticket must meet to be retried. Shared by the discovery
// read and the claim, so the claim re-checks, inside its own UPDATE, exactly
// what made the ticket a candidate.
//
// created_at is stored as text (an ISO string, see lib/db/schema.ts), not a
// native timestamp. It is cast to timestamptz for comparison rather than
// casting the computed side to text, which would compare Postgres's own
// timestamptz-to-text format (space-separated, +00 offset) against JS's
// toISOString() format (T-separated, Z suffix) and risk a wrong lexical sort
// despite both representing the same instant.
function stuckDraftEligible(thresholdMinutes: number): SQL {
  return sql`ai_draft_status = 'pending'
      AND status = 'open'
      AND ai_draft_attempts < ${MAX_AI_DRAFT_RETRIES}
      AND created_at::timestamptz < now() - (${thresholdMinutes} * interval '1 minute')
      AND created_at::timestamptz > now() - interval '24 hours'
      AND ${retryBackoffElapsed(thresholdMinutes)}`
}

// Candidates for the retry sweep. Best-effort discovery only: a slightly
// stale read here is fine, since claimStuckTicketForRetry below re-checks
// the same conditions in its own atomic claim right before any work happens.
export async function getStuckPendingTickets(
  thresholdMinutes: number = STUCK_DRAFT_THRESHOLD_MINUTES
): Promise<{ id: number; org_id: number }[]> {
  const rows = await getDb().execute(sql`
    SELECT id, org_id FROM tickets
    WHERE ${stuckDraftEligible(thresholdMinutes)}
    ORDER BY created_at ASC
    LIMIT 50
  `)
  return rows as unknown as { id: number; org_id: number }[]
}

// Claims a stuck ticket for one retry: a single conditional UPDATE...RETURNING
// that counts the attempt and records when it was made, matching only while
// the ticket is still eligible. Two sweeps (or two bot replicas) racing for
// the same ticket cannot both win: Postgres re-checks the WHERE clause
// against the row the first claim wrote, whose new attempt time makes the
// backoff condition false, so the second claim updates nothing.
//
// Returns null when the ticket is not eligible any more: another process
// claimed it, the original background job finished in the window since the
// sweep's discovery read (ai_draft_status is no longer 'pending'), or its
// retries are used up. Null always means "don't do the work."
//
// When `orgId` is given the claim only matches a ticket owned by that org, so
// a caller naming the wrong org claims nothing. updated_at is left alone: the
// claim is bookkeeping, not a change anyone made to the ticket.
export async function claimStuckTicketForRetry(
  id: number,
  orgId?: number,
  thresholdMinutes: number = STUCK_DRAFT_THRESHOLD_MINUTES
): Promise<Ticket | null> {
  const [row] = await getDb()
    .update(tickets)
    .set({
      aiDraftAttempts: sql`${tickets.aiDraftAttempts} + 1`,
      aiDraftLastAttemptAt: sql`now()`,
    })
    .where(
      and(
        eq(tickets.id, id),
        orgId !== undefined ? eq(tickets.orgId, orgId) : undefined,
        stuckDraftEligible(thresholdMinutes)
      )
    )
    .returning()
  return row ? toTicket(row) : null
}

/**
 * Hands a ticket whose draft could not be generated to a person: needs_human
 * with the reason draft_failed, so the ticket page explains it and the reply
 * form is the way forward rather than an "AI pending" notice that never ends.
 *
 * Only a ticket still pending changes, so a draft that was written (or a
 * ticket already handed to a person) is never overwritten. With
 * `onlyIfRetriesExhausted` the ticket also has to have used up its sweep
 * retries; that is the call for an error a retry might fix, which leaves the
 * ticket pending for the sweep until the last retry fails.
 *
 * Returns true when this call made the change, so the caller notifies the
 * team exactly once.
 */
export async function markAIDraftFailed(
  id: number,
  { onlyIfRetriesExhausted }: { onlyIfRetriesExhausted: boolean }
): Promise<boolean> {
  const rows = await getDb()
    .update(tickets)
    .set({
      aiDraftStatus: 'needs_human',
      aiDraftSkipReason: 'draft_failed',
      updatedAt: new Date().toISOString(),
    })
    .where(
      and(
        eq(tickets.id, id),
        eq(tickets.aiDraftStatus, 'pending'),
        onlyIfRetriesExhausted ? gte(tickets.aiDraftAttempts, MAX_AI_DRAFT_RETRIES) : undefined
      )
    )
    .returning({ id: tickets.id })
  return rows.length > 0
}

/**
 * Hands to a person every ticket whose sweep retries are used up but whose
 * draft is still pending after the last retry had its full wait to finish:
 * a retry that died without recording its failure (a crash or a redeploy
 * mid-run) would otherwise leave the ticket "AI pending" for good. Returns
 * the tickets it changed, for the caller to notify each org once.
 */
export async function failExhaustedAIDraftRetries(
  thresholdMinutes: number = STUCK_DRAFT_THRESHOLD_MINUTES
): Promise<{ id: number; orgId: number; orgTicketNumber: number }[]> {
  return getDb()
    .update(tickets)
    .set({
      aiDraftStatus: 'needs_human',
      aiDraftSkipReason: 'draft_failed',
      updatedAt: new Date().toISOString(),
    })
    .where(
      and(
        eq(tickets.aiDraftStatus, 'pending'),
        eq(tickets.status, 'open'),
        gte(tickets.aiDraftAttempts, MAX_AI_DRAFT_RETRIES),
        retryBackoffElapsed(thresholdMinutes)
      )
    )
    .returning({ id: tickets.id, orgId: tickets.orgId, orgTicketNumber: tickets.orgTicketNumber })
}

/**
 * Claims the right to announce a new ticket (dashboard notification, push,
 * email). Returns true for exactly one caller per ticket: the conditional
 * update stamps new_ticket_notified_at only while it is still null. The
 * announcement belongs to the ticket's arrival, so a retried draft, which
 * runs the same background job again, finds it already claimed and skips it,
 * while a ticket whose first job never ran at all is still announced once by
 * its retry.
 */
export async function claimNewTicketAnnouncement(id: number): Promise<boolean> {
  const rows = await getDb()
    .update(tickets)
    .set({ newTicketNotifiedAt: sql`now()` })
    .where(and(eq(tickets.id, id), isNull(tickets.newTicketNotifiedAt)))
    .returning({ id: tickets.id })
  return rows.length > 0
}

export async function markDiscordDeleted(sourceMessageId: string): Promise<void> {
  await getDb()
    .update(tickets)
    .set({ discordDeletedAt: new Date().toISOString(), updatedAt: new Date().toISOString() })
    .where(eq(tickets.sourceMessageId, sourceMessageId))
}

export async function markThreadDiscordDeleted(threadId: string): Promise<void> {
  await getDb()
    .update(tickets)
    .set({ discordDeletedAt: new Date().toISOString(), updatedAt: new Date().toISOString() })
    .where(eq(tickets.sourceThreadId, threadId))
}

export interface ThreadMessageInput {
  /** Who wrote it, as the channel names them. Defaults to "Customer". */
  authorName?: string
  /** The channel's own id for this message; makes a redelivery a no-op. */
  messageId?: string
  /** The original message time when importing conversation history. */
  occurredAt?: string
}

/**
 * Record an inbound customer message as a follow-up on an existing ticket:
 * an email reply, or a message in a chat/forum/issue thread the ticket came
 * from. Reopens the ticket if it was resolved/closed — a reply means the issue
 * isn't actually done. System path (webhook ingest), so unscoped by design.
 * Returns false for a duplicate, or null if the ticket no longer exists.
 */
export async function recordCustomerReply(
  ticketId: number,
  content: string,
  input: ThreadMessageInput = {}
): Promise<boolean | null> {
  const [workspace] = await getDb().select({ orgId: tickets.orgId }).from(tickets).where(eq(tickets.id, ticketId)).limit(1)
  if (!workspace) return null

  const authorName = input.authorName ?? 'Customer'
  return getDb().transaction(async (tx) => {
    // Reply writers can proceed together. Bulk clear takes the exclusive
    // lock before reading either the tickets or the bell notifications.
    await lockTicketActivity(tx, workspace.orgId, 'shared')
    const [row] = await tx.select().from(tickets)
      .where(and(eq(tickets.id, ticketId), eq(tickets.orgId, workspace.orgId))).limit(1)
    if (!row) return null
    const ticket = toTicket(row)
    const inserted = await tx.insert(ticketReplies).values({
      ticketId,
      staffName: authorName,
      content,
      authorRole: 'customer',
      sourceMessageId: input.messageId ?? null,
      ...(input.occurredAt ? { createdAt: input.occurredAt } : {}),
    }).onConflictDoNothing().returning({ id: ticketReplies.id })
    if (inserted.length === 0) return false

    const at = new Date()
    const wasClosed = ticket.status === 'resolved' || ticket.status === 'closed'
    await tx.update(tickets).set({
      ...(wasClosed ? { status: 'open' } : {}),
      updatedAt: at.toISOString(),
      lastActivityAt: at,
      // Persist the top-level transaction ID for dashboard visibility checks.
      lastCustomerReplyXid: sql`pg_current_xact_id()::text`,
      lastCustomerReplyAt: sql`greatest(
        clock_timestamp(),
        ${tickets.lastSeenAt} + interval '1 microsecond',
        ${tickets.lastCustomerReplyAt}
      )`,
    }).where(eq(tickets.id, ticketId))

    await tx.insert(ticketEvents).values({
      ticketId,
      eventType: 'customer_reply',
      oldValue: wasClosed ? ticket.status : null,
      newValue: wasClosed ? 'open' : null,
      actor: 'customer',
    })
    await tx.insert(notifications).values({
      ticketId,
      orgId: row.orgId,
      type: 'ticket_activity',
      message: ticketActivityMessage(ticket, authorName, content),
    })
    return true
  }, { isolationLevel: 'read committed' })
}

/**
 * Keep a reply answerLoops itself posted to the channel in the ticket's thread,
 * so the conversation reads in full. It is a record of something already sent:
 * it does not change the ticket's status, log an event, or notify anyone. The
 * channel's id for the posted message is what makes a repeat store once, and
 * lets a later reply to that message find this ticket. Returns false when this
 * exact message is already stored.
 */
export async function recordAnswerLoopsReply(
  ticketId: number,
  content: string,
  input: ThreadMessageInput = {}
): Promise<boolean> {
  const inserted = await getDb()
    .insert(ticketReplies)
    .values({
      ticketId,
      staffName: 'answerLoops',
      content,
      authorRole: 'ai',
      sourceMessageId: input.messageId ?? null,
    })
    .onConflictDoNothing()
    .returning({ id: ticketReplies.id })
  if (inserted.length > 0) await touchTicketActivity(ticketId)
  return inserted.length > 0
}

/**
 * Whether answerLoops itself posted the message with this channel id, in this
 * workspace and channel: an answer (stored by recordAnswerLoopsReply), a reply
 * a team member sent from the dashboard (addTicketReply keeps the posted id),
 * or the rating prompt sent after an answer. Channels that deliver every new
 * message to the webhook, answerLoops's own included, use this to skip them.
 */
export async function isPostedByAnswerLoops(messageId: string, orgId: number, platform: SourcePlatform): Promise<boolean> {
  const db = getDb()
  const inChannel = and(eq(tickets.orgId, orgId), eq(tickets.sourcePlatform, platform))
  const [reply] = await db
    .select({ id: ticketReplies.id })
    .from(ticketReplies)
    .innerJoin(tickets, eq(tickets.id, ticketReplies.ticketId))
    .where(and(
      inChannel,
      or(
        and(eq(ticketReplies.authorRole, 'ai'), eq(ticketReplies.sourceMessageId, messageId)),
        and(eq(ticketReplies.authorRole, 'staff'), eq(ticketReplies.discordMsgId, messageId))
      )
    ))
    .limit(1)
  if (reply) return true
  const [prompt] = await db
    .select({ id: csatMessages.messageId })
    .from(csatMessages)
    .innerJoin(tickets, eq(tickets.id, csatMessages.ticketId))
    .where(and(inChannel, eq(csatMessages.messageId, messageId)))
    .limit(1)
  return !!prompt
}

/**
 * Keep a message in a ticket's thread without treating it as a customer
 * follow-up: it does not reopen the ticket, log an event, or notify anyone.
 * Used for maintainers' messages so the conversation reads completely.
 * Returns false when this exact message is already stored.
 */
export async function recordThreadContext(
  ticketId: number,
  content: string,
  input: ThreadMessageInput & { authorName: string }
): Promise<boolean> {
  const inserted = await getDb()
    .insert(ticketReplies)
    .values({
      ticketId,
      staffName: input.authorName,
      content,
      authorRole: 'context',
      sourceMessageId: input.messageId ?? null,
      ...(input.occurredAt ? { createdAt: input.occurredAt } : {}),
    })
    .onConflictDoNothing()
    .returning({ id: ticketReplies.id })
  if (inserted.length > 0) await touchTicketActivity(ticketId)
  return inserted.length > 0
}

// Remove dependent records before deleting the ticket.
export async function deleteTicket(id: number): Promise<void> {
  const db = getDb()
  let orgId: number | null = null
  await db.transaction(async (tx) => {
    const [ticket] = await tx.select({ orgId: tickets.orgId }).from(tickets).where(eq(tickets.id, id)).limit(1)
    if (!ticket) return
    orgId = ticket.orgId

    // Deletion removes dependents before the ticket. Exclude bulk updates
    // and new reply writes before taking any of those row locks.
    await lockTicketActivity(tx, ticket.orgId, 'exclusive')
    await tx.update(kbArticles).set({ sourceTicketId: null }).where(eq(kbArticles.sourceTicketId, id))
    await tx.delete(notifications).where(eq(notifications.ticketId, id))
    await tx.delete(ticketEmbeddings).where(eq(ticketEmbeddings.ticketId, id))
    await tx.delete(ticketLinks).where(eq(ticketLinks.ticketId, id))
    await tx.delete(ticketLinks).where(eq(ticketLinks.relatedId, id))
    await tx.delete(ticketFeedback).where(eq(ticketFeedback.ticketId, id))
    await tx.delete(answerMessages).where(eq(answerMessages.ticketId, id))
    await tx.delete(csatMessages).where(eq(csatMessages.ticketId, id))
    await tx.delete(csatRatings).where(eq(csatRatings.ticketId, id))
    await tx.delete(ticketReplies).where(eq(ticketReplies.ticketId, id))
    await tx.delete(ticketEvents).where(eq(ticketEvents.ticketId, id))
    await tx.delete(aiAssessments).where(eq(aiAssessments.ticketId, id))
    await tx.delete(tickets).where(eq(tickets.id, id))
  }, { isolationLevel: 'read committed' })
  // Detaching saved articles from the ticket changes the resolutions-only counts.
  if (orgId !== null) forgetArticleReviewStateCounts(orgId)
}
