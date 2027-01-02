import { and, eq, ne, sql, type SQL } from 'drizzle-orm'
import { getDb } from '../drizzle'
import { selfHostPromptClicks, selfHostPromptState, tickets } from '../schema'
import {
  MOMENT_ASK,
  PROMPT_MOMENTS,
  isPromptAsk,
  type PromptMoment,
  type PromptStates,
} from '@/lib/self-host-prompts/moments'

/** A person's answers to each ask; an ask they have never been shown is null. */
export async function getPromptStates(userId: number): Promise<PromptStates> {
  const rows = await getDb()
    .select({
      ask: selfHostPromptState.ask,
      snoozedAt: selfHostPromptState.snoozedAt,
      dismissedAt: selfHostPromptState.dismissedAt,
      clickedAt: selfHostPromptState.clickedAt,
      lastMoment: selfHostPromptState.lastMoment,
    })
    .from(selfHostPromptState)
    .where(eq(selfHostPromptState.userId, userId))
  const states: PromptStates = { star: null, feedback: null }
  for (const { ask, ...state } of rows) {
    if (isPromptAsk(ask)) states[ask] = state
  }
  return states
}

/** SQL rank of a moment, matching momentRank() in lib/self-host-prompts/moments.ts. */
function momentRankSql(column: SQL): SQL {
  const cases = PROMPT_MOMENTS.map((m, i) => sql`WHEN ${sql.raw(`'${m}'`)} THEN ${sql.raw(String(i))}`)
  return sql`(CASE ${column} ${sql.join(cases, sql` `)} ELSE -1 END)`
}

/**
 * Records that `moment` was shown, on the row for its ask. The stored moment
 * only moves forward, so a late write for an earlier moment cannot make a
 * later one appear again.
 */
export async function markMomentShown(userId: number, moment: PromptMoment): Promise<void> {
  const ask = MOMENT_ASK[moment]
  const isLater = sql`${momentRankSql(sql`excluded.last_moment`)} > ${momentRankSql(sql`${selfHostPromptState.lastMoment}`)}`
  await getDb()
    .insert(selfHostPromptState)
    .values({ userId, ask, lastMoment: moment, lastMomentAt: sql`now()` })
    .onConflictDoUpdate({
      target: [selfHostPromptState.userId, selfHostPromptState.ask],
      set: {
        lastMoment: sql`CASE WHEN ${isLater} THEN excluded.last_moment ELSE ${selfHostPromptState.lastMoment} END`,
        lastMomentAt: sql`CASE WHEN ${isLater} THEN now() ELSE ${selfHostPromptState.lastMomentAt} END`,
        updatedAt: sql`now()`,
      },
    })
}

export type PromptDismissal = 'snooze' | 'forever'

/**
 * "Not now" (snooze: nothing from this ask for 60 days) or "Don't ask again"
 * (forever), for the ask `moment` makes only. The answered moment is recorded
 * as shown too, so it never comes back.
 */
export async function dismissPrompt(userId: number, moment: PromptMoment, kind: PromptDismissal): Promise<void> {
  await markMomentShown(userId, moment)
  await getDb()
    .update(selfHostPromptState)
    .set(kind === 'forever' ? { dismissedAt: sql`now()`, updatedAt: sql`now()` } : { snoozedAt: sql`now()`, updatedAt: sql`now()` })
    .where(and(eq(selfHostPromptState.userId, userId), eq(selfHostPromptState.ask, MOMENT_ASK[moment])))
}

/**
 * Counts a click on the link for `moment`, and, for a signed-in person,
 * records that they followed that ask's link so it is not offered again.
 */
export async function recordPromptClick(userId: number | null, moment: PromptMoment): Promise<void> {
  const db = getDb()
  await db
    .insert(selfHostPromptClicks)
    .values({ moment, clicks: 1, lastClickedAt: sql`now()` })
    .onConflictDoUpdate({
      target: selfHostPromptClicks.moment,
      set: { clicks: sql`${selfHostPromptClicks.clicks} + 1`, lastClickedAt: sql`now()` },
    })
  if (userId === null) return
  await markMomentShown(userId, moment)
  await db
    .update(selfHostPromptState)
    .set({ clickedAt: sql`COALESCE(${selfHostPromptState.clickedAt}, now())`, updatedAt: sql`now()` })
    .where(and(eq(selfHostPromptState.userId, userId), eq(selfHostPromptState.ask, MOMENT_ASK[moment])))
}

/** How many of the org's tickets have an approved AI answer (approved as written or edited). */
export async function countApprovedAIAnswers(orgId: number): Promise<number> {
  const [row] = await getDb()
    .select({ n: sql<number>`COUNT(*)::int` })
    .from(tickets)
    .where(and(eq(tickets.orgId, orgId), eq(tickets.aiDraftStatus, 'approved')))
  return row?.n ?? 0
}

/**
 * Questions answered by AI in the org: tickets answered automatically (the
 * dashboard's Auto-Answered count) plus tickets whose AI draft a person
 * approved. Duplicates are left out, as they are on the dashboard.
 */
export async function countAIAnsweredQuestions(orgId: number): Promise<number> {
  const [row] = await getDb()
    .select({ n: sql<number>`COUNT(*)::int` })
    .from(tickets)
    .where(
      and(
        eq(tickets.orgId, orgId),
        ne(tickets.status, 'duplicate'),
        sql`(${tickets.aiDraftStatus} = 'approved' OR EXISTS (
          SELECT 1 FROM ai_assessments a
          WHERE a.ticket_id = ${tickets.id} AND a.auto_deflected = 1 AND COALESCE(a.held_reason, '') NOT IN ('send_unconfirmed', 'send_queued')
        ))`,
      ),
    )
  return row?.n ?? 0
}
