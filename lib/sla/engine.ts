import { sql } from 'drizzle-orm'
import { getDb } from '@/lib/db/drizzle'
import { getSLAConfig } from '@/lib/db/queries/sla'
import { slaResolveBreachedSql, slaResponseBreachedSql } from '@/lib/sla/breach-sql'
import { parseSlaDeadline } from '@/lib/sla/deadline'
import type { Priority } from '@/types'

export async function calculateDeadlines(priority: Priority, orgId: number, createdAt: Date = new Date()) {
  const config = await getSLAConfig(priority, orgId)
  if (!config) {
    return { sla_response_deadline: null, sla_resolve_deadline: null }
  }

  const responseDeadline = new Date(createdAt.getTime() + config.response_hours * 3_600_000)
  const resolveDeadline = new Date(createdAt.getTime() + config.resolve_hours * 3_600_000)

  return {
    sla_response_deadline: responseDeadline.toISOString(),
    sla_resolve_deadline: resolveDeadline.toISOString(),
  }
}

interface SlaBreachedTicket {
  id: number
  org_ticket_number: number
}

// Writes the met = 0 flags for undecided targets that have breached, by the
// same rule the readers use (lib/sla/breach-sql.ts), so a flag never marks a
// ticket the readers wouldn't already count. It runs when a new ticket
// arrives, so the flags can lag; the readers decide from the deadline and
// don't depend on it.
export async function checkSlaBreaches(orgId: number): Promise<SlaBreachedTicket[]> {
  const db = getDb()
  const now = new Date().toISOString()

  await db.execute(sql`
    UPDATE tickets
    SET sla_response_met = 0, updated_at = ${now}
    WHERE org_id = ${orgId}
      AND sla_response_met IS NULL
      AND ${slaResponseBreachedSql}
  `)

  await db.execute(sql`
    UPDATE tickets
    SET sla_resolve_met = 0, updated_at = ${now}
    WHERE org_id = ${orgId}
      AND sla_resolve_met IS NULL
      AND ${slaResolveBreachedSql}
  `)

  const cutoff = new Date(Date.now() - 60_000).toISOString()
  const rows = await db.execute(sql`
    SELECT id, org_ticket_number FROM tickets
    WHERE org_id = ${orgId}
      AND (sla_response_met = 0 OR sla_resolve_met = 0)
      AND updated_at > ${cutoff}
  `)
  return (rows as unknown as { id: number; org_ticket_number: number }[]).map((r) => ({
    id: r.id,
    org_ticket_number: r.org_ticket_number,
  }))
}

/**
 * Whether a ticket's response and resolve targets are breached, decided from
 * the deadline as well as the met flags. The SQL readers use the same rule
 * from lib/sla/breach-sql.ts; the two must stay the same, and
 * tests/unit/sla-breach-sql.postgres.test.ts checks that they agree.
 */
export function getSLAStatus(ticket: {
  sla_response_deadline: string | null
  sla_resolve_deadline: string | null
  sla_response_met: 0 | 1 | null
  sla_resolve_met: 0 | 1 | null
  status: string
}) {
  const now = new Date()
  // A deadline that isn't a valid timestamp counts as no deadline, matching
  // the SQL in lib/sla/breach-sql.ts.
  const responseDeadline = parseSlaDeadline(ticket.sla_response_deadline)
  const resolveDeadline = parseSlaDeadline(ticket.sla_resolve_deadline)

  const responseBreached =
    ticket.sla_response_met === 0 ||
    (ticket.sla_response_met === null &&
      responseDeadline !== null &&
      responseDeadline < now &&
      ticket.status === 'open')

  const resolveBreached =
    ticket.sla_resolve_met === 0 ||
    (ticket.sla_resolve_met === null &&
      resolveDeadline !== null &&
      resolveDeadline < now &&
      !['resolved', 'closed', 'duplicate'].includes(ticket.status))

  const responseDeadlineMs = responseDeadline ? responseDeadline.getTime() - now.getTime() : null

  const resolveDeadlineMs = resolveDeadline ? resolveDeadline.getTime() - now.getTime() : null

  return {
    responseBreached,
    resolveBreached,
    anyBreached: responseBreached || resolveBreached,
    responseRemainingMs: responseDeadlineMs,
    resolveRemainingMs: resolveDeadlineMs,
  }
}
