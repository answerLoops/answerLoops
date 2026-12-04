/**
 * When a workspace's daily email is due.
 *
 * A workspace picks a time zone, a send hour (00–23) and either every day or
 * weekdays (Mon–Fri in its own time zone). The digest is due once the local
 * hour is at or past the send hour, so a sweep that runs late, or a send hour
 * that falls in a daylight-saving gap, still fires that same local day. The
 * caller records `localDate` so it sends at most once per local day.
 *
 * Pure code: no database, Intl only.
 */

export type DigestDays = 'every_day' | 'weekdays'

export interface DigestSchedule {
  timeZone: string
  hour: number
  days: DigestDays
}

export const DIGEST_DAYS: readonly DigestDays[] = ['every_day', 'weekdays']

export const DEFAULT_DIGEST_SCHEDULE: DigestSchedule = {
  timeZone: 'America/New_York',
  hour: 9,
  days: 'every_day',
}

const SUPPORTED_TIME_ZONES = Intl.supportedValuesOf('timeZone')

/** Every time zone the settings picker offers, with UTC included once. */
export const DIGEST_TIME_ZONES: string[] = SUPPORTED_TIME_ZONES.includes('UTC')
  ? [...SUPPORTED_TIME_ZONES]
  : [...SUPPORTED_TIME_ZONES, 'UTC']

const TIME_ZONE_SET: ReadonlySet<string> = new Set(DIGEST_TIME_ZONES)

const TIME_ZONE_ERROR = 'Pick a time zone from the list.'
const HOUR_ERROR = 'Pick an hour between 00:00 and 23:00.'
const DAYS_ERROR = 'Pick Every day or Weekdays.'

function parseHour(raw: unknown): number | null {
  let hour: number
  if (typeof raw === 'number') {
    hour = raw
  } else if (typeof raw === 'string' && /^\d{1,2}$/.test(raw)) {
    hour = Number(raw)
  } else {
    return null
  }
  return Number.isInteger(hour) && hour >= 0 && hour <= 23 ? hour : null
}

function isDigestDays(raw: unknown): raw is DigestDays {
  return typeof raw === 'string' && (DIGEST_DAYS as readonly string[]).includes(raw)
}

export function validateDigestSchedule(
  raw: unknown,
): { ok: true; value: DigestSchedule } | { ok: false; error: string } {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ok: false, error: TIME_ZONE_ERROR }
  }
  const input = raw as Record<string, unknown>

  const timeZone = input.timeZone
  if (typeof timeZone !== 'string' || !TIME_ZONE_SET.has(timeZone)) {
    return { ok: false, error: TIME_ZONE_ERROR }
  }

  const hour = parseHour(input.hour)
  if (hour === null) return { ok: false, error: HOUR_ERROR }

  const days = input.days
  if (!isDigestDays(days)) return { ok: false, error: DAYS_ERROR }

  return { ok: true, value: { timeZone, hour, days } }
}

const formatters = new Map<string, Intl.DateTimeFormat>()

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timeZone)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      weekday: 'short',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
    })
    formatters.set(timeZone, formatter)
  }
  return formatter
}

const WEEKDAYS: ReadonlySet<string> = new Set(['Mon', 'Tue', 'Wed', 'Thu', 'Fri'])

export function digestDue(now: Date, s: DigestSchedule): { due: boolean; localDate: string } {
  const parts: Partial<Record<Intl.DateTimeFormatPartTypes, string>> = {}
  for (const part of formatterFor(s.timeZone).formatToParts(now)) parts[part.type] = part.value

  const { year, month, day, hour, weekday } = parts
  if (!year || !month || !day || !hour || !weekday) {
    throw new Error(`Could not read the local time in ${s.timeZone}`)
  }

  const localDate = `${year}-${month}-${day}`
  const localHour = Number(hour)
  const dayAllowed = s.days === 'every_day' || WEEKDAYS.has(weekday)

  return { due: dayAllowed && localHour >= s.hour, localDate }
}
