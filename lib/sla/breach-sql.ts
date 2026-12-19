import { sql, type AnyColumn, type SQL } from 'drizzle-orm'
import { tickets } from '@/lib/db/schema'
import { SLA_DEADLINE_PATTERN } from '@/lib/sla/deadline'

/**
 * Whether a ticket has breached its SLA, as SQL conditions on the tickets
 * table. These are the SQL form of getSLAStatus in lib/sla/engine.ts, and the
 * two must stay the same rule: a change to one is a change to both.
 *
 * A target counts as breached when it was flagged as missed (met = 0), or when
 * it was never decided (met IS NULL), its deadline has passed, and the ticket
 * is still in a state where the target applies. checkSlaBreaches still writes
 * the met = 0 flags, but it only runs when a new ticket arrives, so readers
 * use these conditions instead of trusting the flags to be current.
 *
 * The deadline columns are text holding ISO timestamps. They are cast to
 * timestamptz so they compare as instants rather than as strings, which also
 * handles Postgres's own text format. The cast only runs on a value matching
 * SLA_DEADLINE_PATTERN (lib/sla/deadline.ts); anything else is read as no
 * deadline, the same as getSLAStatus does, so one malformed row can't make
 * the tickets list, dashboard, analytics or daily email fail. The ::text keeps
 * the match working if the columns become timestamptz.
 *
 * `met IS NOT DISTINCT FROM 0` rather than `met = 0`, so a NULL flag gives
 * false instead of NULL, and COALESCE turns a missing or unusable deadline's
 * NULL comparison into false. Each condition is then always true or false,
 * and is safe to negate or select as a value.
 */

if (SLA_DEADLINE_PATTERN.includes("'")) throw new Error('SLA_DEADLINE_PATTERN must not contain a quote')
const deadlinePattern = sql.raw(`'${SLA_DEADLINE_PATTERN}'`)

/**
 * The deadline as a timestamptz, or NULL when it is missing or not a valid
 * timestamp. Only for a column: with a literal constant, Postgres may fold the
 * CASE and run the cast before checking the pattern.
 */
function deadlineAt(column: AnyColumn): SQL {
  return sql`CASE WHEN ${column}::text ~ ${deadlinePattern} THEN ${column}::timestamptz END`
}

/** The response target was missed, or has passed while the ticket's status is open. */
export const slaResponseBreachedSql = sql`(${tickets.slaResponseMet} IS NOT DISTINCT FROM 0 OR (
  ${tickets.slaResponseMet} IS NULL
  AND COALESCE(${deadlineAt(tickets.slaResponseDeadline)} < now(), false)
  AND ${tickets.status} = 'open'
))`

/** The resolve target was missed, or has passed while the ticket is still unresolved. */
export const slaResolveBreachedSql = sql`(${tickets.slaResolveMet} IS NOT DISTINCT FROM 0 OR (
  ${tickets.slaResolveMet} IS NULL
  AND COALESCE(${deadlineAt(tickets.slaResolveDeadline)} < now(), false)
  AND ${tickets.status} NOT IN ('resolved', 'closed', 'duplicate')
))`

/** Either target is breached. */
export const slaAnyBreachedSql = sql`(${slaResponseBreachedSql} OR ${slaResolveBreachedSql})`
