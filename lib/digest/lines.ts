/**
 * The counts behind the daily email's checklist, one per line.
 *
 * Every count is scoped to one workspace. The ticket lines that cover "since
 * the last email" use the window [windowStart, now). The other lines count
 * what is still outstanding: leads not yet sent to the team, canary alerts not
 * yet reported, a disconnected mailbox, and an overage budget reached this
 * month. The "past target" line uses the
 * same condition as the /tickets?pastTarget=1 list it links to, so the number
 * in the email matches the list.
 *
 * tickets.created_at and tickets.resolved_at are stored as text. Rows written
 * by the app hold JS ISO strings, and rows that took the column default hold
 * Postgres's own text format, so both are cast to timestamptz before they are
 * compared instead of being compared as strings.
 */

import { and, count, eq, gte, isNull, lt, sql, type SQL } from 'drizzle-orm'
import { ticketCardConditions } from '@/lib/db/queries/tickets'
import { formatPeriod } from '@/lib/billing/overage'
import {
  billingAlerts,
  emailOauthConnections,
  orgs,
  kbCanaryQuestions,
  tickets,
  widgetDailyLimitEvents,
  widgetLeads,
} from '@/lib/db/schema'
import type { DbOrTx } from '@/lib/digest/recipients'

export interface DigestCounts {
  pastTarget: number
  waiting: number
  resolved: number
  leads: number
  canaries: number
  limitEvents: number
  mailboxDisconnected: number
  overBudget: number
}

export const EMPTY_DIGEST_COUNTS: DigestCounts = Object.freeze({
  pastTarget: 0,
  waiting: 0,
  resolved: 0,
  leads: 0,
  canaries: 0,
  limitEvents: 0,
  mailboxDisconnected: 0,
  overBudget: 0,
})

/** True when no line has anything to report. */
export function isEmptyDigest(c: DigestCounts): boolean {
  return (Object.keys(EMPTY_DIGEST_COUNTS) as (keyof DigestCounts)[]).every((key) => c[key] === 0)
}

export async function computeDigestCounts(
  db: DbOrTx,
  orgId: number,
  windowStart: Date,
  now: Date
): Promise<DigestCounts> {
  const from = windowStart.toISOString()
  const until = now.toISOString()

  const countTickets = (condition: SQL | undefined) => async () => {
    const [row] = await db.select({ n: count() }).from(tickets).where(and(eq(tickets.orgId, orgId), condition))
    return row?.n ?? 0
  }

  const queries: Record<keyof DigestCounts, () => Promise<number>> = {
    pastTarget: countTickets(ticketCardConditions.pastTarget),
    // Open tickets from the window that neither the team nor the AI has
    // answered. A customer's own follow-up does not count as an answer.
    waiting: countTickets(sql`${tickets.status} = 'open'
      AND ${tickets.createdAt}::timestamptz >= ${from}::timestamptz
      AND NOT EXISTS (
        SELECT 1 FROM ticket_replies r
        WHERE r.ticket_id = ${tickets.id} AND r.author_role IN ('staff', 'ai')
      )`),
    resolved: countTickets(sql`${tickets.status} IN ('resolved', 'closed')
      AND ${tickets.resolvedAt}::timestamptz >= ${from}::timestamptz
      AND ${tickets.resolvedAt}::timestamptz < ${until}::timestamptz`),
    leads: async () => {
      const [row] = await db
        .select({ n: count() })
        .from(widgetLeads)
        .where(and(eq(widgetLeads.orgId, orgId), isNull(widgetLeads.notifiedAt)))
      return row?.n ?? 0
    },
    canaries: async () => {
      const [row] = await db
        .select({ n: count() })
        .from(kbCanaryQuestions)
        .where(
          and(
            eq(kbCanaryQuestions.orgId, orgId),
            eq(kbCanaryQuestions.driftState, 'alerted'),
            isNull(kbCanaryQuestions.driftReportedAt)
          )
        )
      return row?.n ?? 0
    },
    limitEvents: async () => {
      const [row] = await db
        .select({ n: count() })
        .from(widgetDailyLimitEvents)
        .where(
          and(
            eq(widgetDailyLimitEvents.orgId, orgId),
            gte(widgetDailyLimitEvents.createdAt, windowStart),
            lt(widgetDailyLimitEvents.createdAt, now)
          )
        )
      return row?.n ?? 0
    },
    mailboxDisconnected: async () => {
      const [row] = await db
        .select({ n: count() })
        .from(emailOauthConnections)
        .where(and(eq(emailOauthConnections.orgId, orgId), eq(emailOauthConnections.status, 'disconnected')))
      return row?.n ?? 0
    },
    // This month's Pro overage has reached the budget the owner has now. An
    // alert against a budget since raised or cleared no longer counts.
    overBudget: async () => {
      const [row] = await db
        .select({ n: count() })
        .from(billingAlerts)
        .innerJoin(orgs, eq(orgs.id, billingAlerts.orgId))
        .where(
          and(
            eq(billingAlerts.orgId, orgId),
            eq(billingAlerts.scope, formatPeriod(now)),
            eq(billingAlerts.kind, 'budget_100'),
            eq(billingAlerts.basis, orgs.overageBudgetCents)
          )
        )
      return row?.n ?? 0
    },
  }

  const keys = Object.keys(queries) as (keyof DigestCounts)[]
  const values: number[] = []
  // One after another: eight small counts for one workspace, and building
  // several workspaces at once never takes most of the connection pool.
  for (const key of keys) values.push(await queries[key]())
  return Object.fromEntries(keys.map((key, i) => [key, values[i]])) as unknown as DigestCounts
}
