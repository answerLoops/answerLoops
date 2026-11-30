import { and, eq, desc, sql } from 'drizzle-orm'
import { getDb } from '../drizzle'
import { faqSnapshots, tickets } from '../schema'
import type { FAQSnapshot, FAQSnapshotStatus } from '@/types'

// A generated FAQ is saved as a draft. Only an owner or admin can publish it,
// and only published snapshots are served (the FAQ page's live FAQ, the agent
// API and MCP get_faq). See drizzle/0093_faq_snapshot_review.sql.

function toFAQ(row: typeof faqSnapshots.$inferSelect): FAQSnapshot {
  return {
    id: row.id,
    week_start: row.weekStart,
    week_end: row.weekEnd,
    content: row.content,
    ticket_count: row.ticketCount,
    generated_at: row.generatedAt,
    status: row.status as FAQSnapshotStatus,
    published_at: row.publishedAt,
  }
}

/** The FAQ the workspace serves: the most recently published snapshot. */
export async function getLatestFAQ(orgId: number): Promise<FAQSnapshot | null> {
  const [row] = await getDb()
    .select()
    .from(faqSnapshots)
    .where(and(eq(faqSnapshots.orgId, orgId), eq(faqSnapshots.status, 'published')))
    // Snapshots published before review existed have no published_at.
    .orderBy(desc(sql`coalesce(${faqSnapshots.publishedAt}, ${faqSnapshots.generatedAt})`), desc(faqSnapshots.id))
    .limit(1)
  return row ? toFAQ(row) : null
}

/** The draft waiting for review, if there is one (at most one per workspace). */
export async function getFAQDraft(orgId: number): Promise<FAQSnapshot | null> {
  const [row] = await getDb()
    .select()
    .from(faqSnapshots)
    .where(and(eq(faqSnapshots.orgId, orgId), eq(faqSnapshots.status, 'draft')))
    .limit(1)
  return row ? toFAQ(row) : null
}

/**
 * Saves a newly generated FAQ as the workspace's draft, replacing any draft
 * already waiting. Nothing is served until the draft is published.
 */
export async function saveFAQDraft(
  weekStart: string,
  weekEnd: string,
  content: string,
  ticketCount: number,
  orgId: number
): Promise<FAQSnapshot> {
  const [row] = await getDb()
    .insert(faqSnapshots)
    .values({ orgId, weekStart, weekEnd, content, ticketCount, status: 'draft' })
    .onConflictDoUpdate({
      target: faqSnapshots.orgId,
      targetWhere: sql`status = 'draft'`,
      set: { weekStart, weekEnd, content, ticketCount, generatedAt: sql`now()` },
    })
    .returning()
  return toFAQ(row)
}

/**
 * Publishes the draft with this id, making it the FAQ the workspace serves.
 * Returns null when there is no such draft in the workspace (already
 * published, discarded, replaced by a newer draft, or another workspace's).
 */
export async function publishFAQDraft(id: number, orgId: number, userId: number): Promise<FAQSnapshot | null> {
  const [row] = await getDb()
    .update(faqSnapshots)
    .set({ status: 'published', publishedAt: new Date().toISOString(), publishedBy: userId })
    .where(and(eq(faqSnapshots.id, id), eq(faqSnapshots.orgId, orgId), eq(faqSnapshots.status, 'draft')))
    .returning()
  return row ? toFAQ(row) : null
}

/** Deletes the draft with this id. Returns false when there is no such draft. */
export async function discardFAQDraft(id: number, orgId: number): Promise<boolean> {
  const rows = await getDb()
    .delete(faqSnapshots)
    .where(and(eq(faqSnapshots.id, id), eq(faqSnapshots.orgId, orgId), eq(faqSnapshots.status, 'draft')))
    .returning({ id: faqSnapshots.id })
  return rows.length > 0
}

export async function getResolvedTicketsThisWeek(orgId: number): Promise<Array<{
  id: number
  content: string
  category: string | null
  ai_summary: string | null
  resolution_notes: string | null
}>> {
  const weekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString()
  const rows = await getDb()
    .select({
      id: tickets.id,
      content: tickets.content,
      category: tickets.category,
      ai_summary: tickets.aiSummary,
      resolution_notes: tickets.resolutionNotes,
    })
    .from(tickets)
    .where(
      sql`${tickets.status} IN ('resolved', 'closed') AND ${tickets.resolvedAt} > ${weekAgo} AND ${tickets.orgId} = ${orgId}`
    )
  return rows
}
