/**
 * When a workspace's daily email is due.
 *
 * Every workspace's email goes out at 08:45 New York time
 * (DIGEST_TIME_ZONE, DIGEST_SEND_HOUR, DIGEST_SEND_MINUTE), so it follows US
 * daylight-saving changes. A workspace picks either every day or weekdays
 * (Monday to Friday in New York). The digest is due once the New York time is
 * at or past 08:45 on an allowed day, so a sweep that runs late still fires
 * that same local day. The caller records `localDate` so it sends at most
 * once per local day.
 *
 * nextDigestCheckAt gives the bot the next 08:45 to wake up at; the day rule
 * is applied by digestDue in the runner, not there.
 *
 * Pure code: no database, Intl only.
 */

export type DigestDays = 'every_day' | 'weekdays'

export interface DigestSchedule {
  days: DigestDays
}

export const DIGEST_DAYS: readonly DigestDays[] = ['every_day', 'weekdays']

/** The time zone the send time is read in. */
export const DIGEST_TIME_ZONE = 'America/New_York'

/** The local hour (0-23) in DIGEST_TIME_ZONE the email goes out at or after. */
export const DIGEST_SEND_HOUR = 8

/** The minute past DIGEST_SEND_HOUR the email goes out at or after. */
export const DIGEST_SEND_MINUTE = 45

/** The send time in words, for the settings page. */
export const DIGEST_SEND_TIME_LABEL = '8:45 AM Eastern'

export const DEFAULT_DIGEST_SCHEDULE: DigestSchedule = { days: 'every_day' }

const DAYS_ERROR = 'Pick Every day or Weekdays.'

function isDigestDays(raw: unknown): raw is DigestDays {
  return typeof raw === 'string' && (DIGEST_DAYS as readonly string[]).includes(raw)
}

/** Checks a days value from a form or a caller. */
export function validateDigestDays(raw: unknown): { ok: true; value: DigestDays } | { ok: false; error: string } {
  return isDigestDays(raw) ? { ok: true, value: raw } : { ok: false, error: DAYS_ERROR }
}

const formatter = new Intl.DateTimeFormat('en-US', {
  timeZone: DIGEST_TIME_ZONE,
  hourCycle: 'h23',
  weekday: 'short',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
})

interface LocalTime {
  year: number
  month: number
  day: number
  hour: number
  minute: number
  second: number
  weekday: string
}

/** The wall-clock time in DIGEST_TIME_ZONE at `instant`. */
function localTime(instant: Date): LocalTime {
  const parts: Partial<Record<Intl.DateTimeFormatPartTypes, string>> = {}
  for (const part of formatter.formatToParts(instant)) parts[part.type] = part.value

  const { year, month, day, hour, minute, second, weekday } = parts
  if (!year || !month || !day || !hour || !minute || !second || !weekday) {
    throw new Error(`Could not read the local time in ${DIGEST_TIME_ZONE}`)
  }
  return {
    year: Number(year),
    month: Number(month),
    day: Number(day),
    hour: Number(hour),
    minute: Number(minute),
    second: Number(second),
    weekday,
  }
}

const pad = (n: number) => String(n).padStart(2, '0')

const WEEKDAYS: ReadonlySet<string> = new Set(['Mon', 'Tue', 'Wed', 'Thu', 'Fri'])

const SEND_MINUTE_OF_DAY = DIGEST_SEND_HOUR * 60 + DIGEST_SEND_MINUTE

export function digestDue(now: Date, s: DigestSchedule): { due: boolean; localDate: string } {
  const local = localTime(now)
  const localDate = `${local.year}-${pad(local.month)}-${pad(local.day)}`
  const dayAllowed = s.days === 'every_day' || WEEKDAYS.has(local.weekday)
  const pastSendTime = local.hour * 60 + local.minute >= SEND_MINUTE_OF_DAY

  return { due: dayAllowed && pastSendTime, localDate }
}

/** How far DIGEST_TIME_ZONE's wall clock is ahead of UTC at `instantMs`, in milliseconds. */
function zoneOffsetMs(instantMs: number): number {
  const local = localTime(new Date(instantMs))
  const wallMs = Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute, local.second)
  return wallMs - Math.floor(instantMs / 1000) * 1000
}

/**
 * The instant it is 08:45 in DIGEST_TIME_ZONE on the given calendar date.
 * Out-of-range days roll over (day 32 is the 1st of the next month). 08:45
 * is never inside a daylight-saving jump in New York, which happens at 02:00,
 * so the offset read at the result is the one in force at 08:45.
 */
function sendInstantOn(year: number, month: number, day: number): Date {
  const wallMs = Date.UTC(year, month - 1, day, DIGEST_SEND_HOUR, DIGEST_SEND_MINUTE)
  let instantMs = wallMs - zoneOffsetMs(wallMs)
  // The first guess read the offset at the wrong instant when a change falls
  // between it and the answer; one more pass settles it.
  instantMs = wallMs - zoneOffsetMs(instantMs)
  return new Date(instantMs)
}

/**
 * The next instant that is 08:45 in New York, strictly after `now`, on any
 * day of the week. The bot sleeps until then; the runner decides whether that
 * day is one the workspace gets an email.
 */
export function nextDigestCheckAt(now: Date): Date {
  const local = localTime(now)
  const today = sendInstantOn(local.year, local.month, local.day)
  if (today.getTime() > now.getTime()) return today
  return sendInstantOn(local.year, local.month, local.day + 1)
}

/**
 * The latest instant that is 08:45 in New York at or before `at`: the send
 * time of the digest day `at` belongs to. Before 08:45 that is yesterday's.
 */
export function digestSendTimeAtOrBefore(at: Date): Date {
  const local = localTime(at)
  const today = sendInstantOn(local.year, local.month, local.day)
  if (today.getTime() <= at.getTime()) return today
  return sendInstantOn(local.year, local.month, local.day - 1)
}
