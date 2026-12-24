/**
 * The shape of an SLA deadline that both readers accept: getSLAStatus in
 * lib/sla/engine.ts, and the SQL conditions in lib/sla/breach-sql.ts. A
 * deadline that doesn't match is treated as no deadline, so it is never
 * counted as breached, and the SQL never casts it (a failed cast would make
 * the whole query fail for the workspace).
 *
 * What it accepts, and what that guarantees:
 *
 * - Two forms. ISO with a "T", as Date#toISOString writes
 *   ("2026-01-01T02:00:00.000Z"), where an offset must include minutes
 *   ("+05:30" or "+0530"). And Postgres's timestamptz text form with a space
 *   ("2026-01-01 02:00:00+00"), where the offset may be hours only. Seconds
 *   and fractional seconds are optional in both.
 * - A time zone is required, "Z" or an offset from -15:59 to +15:59. Without
 *   one, Postgres and JavaScript would read the same text as different
 *   instants; past 15:59 Postgres refuses the cast.
 * - Every field is range-checked, including the days in each month and leap
 *   years, and year 0000 is refused.
 *
 * So any string it accepts casts to timestamptz without an error, and
 * new Date() reads it as the same instant (to the millisecond; Postgres keeps
 * microseconds), without rolling an impossible date over. Anything else is
 * treated as no deadline.
 *
 * The source uses only syntax that JavaScript and Postgres regular
 * expressions read the same way, and contains no single quote, so it can be
 * written into SQL as a literal.
 */
const TIME = '([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9](\\.[0-9]+)?)?'
// Postgres refuses offsets past 15:59 ("time zone displacement out of range").
const OFFSET_HOUR = '(0[0-9]|1[0-5])'

export const SLA_DEADLINE_PATTERN =
  '^(?!0000)(' +
  '[0-9]{4}-(0[13578]|1[02])-(0[1-9]|[12][0-9]|3[01])' +
  '|[0-9]{4}-(0[469]|11)-(0[1-9]|[12][0-9]|30)' +
  '|[0-9]{4}-02-(0[1-9]|1[0-9]|2[0-8])' +
  '|([0-9]{2}(0[48]|[2468][048]|[13579][26])|([02468][048]|[13579][26])00)-02-29' +
  ')(' +
  // ISO: the offset needs minutes, because JavaScript rejects "+05" here.
  'T' + TIME + '(Z|[+-]' + OFFSET_HOUR + ':?[0-5][0-9])' +
  // Postgres text form: the offset may be hours only, as in "+00".
  '| ' + TIME + '(Z|[+-]' + OFFSET_HOUR + '(:?[0-5][0-9])?)' +
  ')$'

const deadlineRe = new RegExp(SLA_DEADLINE_PATTERN)

/** The deadline as a Date, or null when there is none or it isn't a valid timestamp. */
export function parseSlaDeadline(deadline: string | null): Date | null {
  if (deadline === null || !deadlineRe.test(deadline)) return null
  const date = new Date(deadline)
  return Number.isNaN(date.getTime()) ? null : date
}
