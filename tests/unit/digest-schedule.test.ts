import { describe, expect, it } from 'vitest'
import {
  DEFAULT_DIGEST_SCHEDULE,
  DIGEST_DAYS,
  DIGEST_TIME_ZONES,
  digestDue,
  validateDigestSchedule,
  type DigestSchedule,
} from '@/lib/digest/schedule'

const ny = (overrides: Partial<DigestSchedule> = {}): DigestSchedule => ({
  timeZone: 'America/New_York',
  hour: 9,
  days: 'every_day',
  ...overrides,
})

describe('digestDue', () => {
  it('is due on a Monday once the local hour reaches the send hour', () => {
    // 14:00Z on 7 Dec is 09:00 EST.
    expect(digestDue(new Date('2026-12-07T14:00:00Z'), ny())).toEqual({
      due: true,
      localDate: '2026-12-07',
    })
  })

  it('is not due one minute before the send hour', () => {
    // 13:59Z on 7 Dec is 08:59 EST.
    expect(digestDue(new Date('2026-12-07T13:59:00Z'), ny())).toEqual({
      due: false,
      localDate: '2026-12-07',
    })
  })

  it('is not due on a Saturday when the schedule is weekdays only', () => {
    // 14:30Z on Sat 5 Dec is 09:30 EST, so only the weekday rule holds it back.
    expect(digestDue(new Date('2026-12-05T14:30:00Z'), ny({ days: 'weekdays' }))).toEqual({
      due: false,
      localDate: '2026-12-05',
    })
  })

  it('is due on a Saturday when the schedule is every day', () => {
    expect(digestDue(new Date('2026-12-05T14:00:00Z'), ny()).due).toBe(true)
  })

  it('is due on a weekday when the schedule is weekdays only', () => {
    expect(digestDue(new Date('2026-12-07T14:00:00Z'), ny({ days: 'weekdays' })).due).toBe(true)
  })

  it('is not due before the send hour', () => {
    expect(digestDue(new Date('2026-12-07T13:00:00Z'), ny())).toEqual({
      due: false,
      localDate: '2026-12-07',
    })
  })

  it('stays due for a late sweep later the same local day', () => {
    // 03:30Z on 8 Dec is 22:30 on 7 Dec in New York.
    expect(digestDue(new Date('2026-12-08T03:30:00Z'), ny())).toEqual({
      due: true,
      localDate: '2026-12-07',
    })
  })

  it('fires on spring-forward day when the send hour falls in the skipped hour', () => {
    // 07:05Z on 14 Mar 2027 is 03:05 EDT; 02:00 local never happens that day.
    expect(digestDue(new Date('2027-03-14T07:05:00Z'), ny({ hour: 2 }))).toEqual({
      due: true,
      localDate: '2027-03-14',
    })
  })

  it('is not due just before the spring-forward jump', () => {
    // 06:59Z on 14 Mar 2027 is 01:59 EST.
    expect(digestDue(new Date('2027-03-14T06:59:00Z'), ny({ hour: 2 })).due).toBe(false)
  })

  it('treats midnight as hour 0, not 24', () => {
    // 05:00Z on 7 Dec is 00:00 in New York.
    expect(digestDue(new Date('2026-12-07T05:00:00Z'), ny({ hour: 0 }))).toEqual({
      due: true,
      localDate: '2026-12-07',
    })
    expect(digestDue(new Date('2026-12-07T05:00:00Z'), ny({ hour: 1 })).due).toBe(false)
  })

  it('uses the Auckland date for a workspace in Auckland', () => {
    // 00:30Z on 7 Dec is 13:30 NZDT on 7 Dec.
    expect(
      digestDue(new Date('2026-12-07T00:30:00Z'), { timeZone: 'Pacific/Auckland', hour: 9, days: 'every_day' }),
    ).toEqual({ due: true, localDate: '2026-12-07' })
    // 12:30Z on 6 Dec is already 01:30 on 7 Dec in Auckland.
    expect(
      digestDue(new Date('2026-12-06T12:30:00Z'), { timeZone: 'Pacific/Auckland', hour: 9, days: 'every_day' }),
    ).toEqual({ due: false, localDate: '2026-12-07' })
  })

  it('applies the weekday rule in the workspace time zone, not UTC', () => {
    // 20:00Z on Sun 6 Dec is 09:00 on Mon 7 Dec in Auckland.
    expect(
      digestDue(new Date('2026-12-06T20:00:00Z'), { timeZone: 'Pacific/Auckland', hour: 9, days: 'weekdays' }),
    ).toEqual({ due: true, localDate: '2026-12-07' })
  })

  it('is not due on a local Saturday that is still Friday in UTC', () => {
    // 20:00Z Fri 4 Dec is 09:00 Sat 5 Dec in Auckland.
    expect(digestDue(new Date('2026-12-04T20:00:00Z'), { timeZone: 'Pacific/Auckland', hour: 9, days: 'weekdays' })).toEqual({
      due: false,
      localDate: '2026-12-05',
    })
  })

  it('gives both repeats of the fall-back hour the same local date', () => {
    // 1 Nov 2026: 01:30 EDT is 05:30Z, 01:30 EST is 06:30Z.
    const s = ny({ hour: 1 })
    expect(digestDue(new Date('2026-11-01T05:30:00Z'), s)).toEqual({ due: true, localDate: '2026-11-01' })
    expect(digestDue(new Date('2026-11-01T06:30:00Z'), s)).toEqual({ due: true, localDate: '2026-11-01' })
  })

  it('works with UTC', () => {
    expect(digestDue(new Date('2026-12-07T09:00:00Z'), { timeZone: 'UTC', hour: 9, days: 'every_day' })).toEqual({
      due: true,
      localDate: '2026-12-07',
    })
  })
})

describe('validateDigestSchedule', () => {
  const valid = { timeZone: 'America/New_York', hour: 9, days: 'every_day' }

  it('accepts a valid schedule', () => {
    expect(validateDigestSchedule(valid)).toEqual({ ok: true, value: valid })
  })

  it('accepts UTC', () => {
    expect(validateDigestSchedule({ ...valid, timeZone: 'UTC' })).toEqual({
      ok: true,
      value: { ...valid, timeZone: 'UTC' },
    })
  })

  it('accepts a numeric string hour from form data', () => {
    expect(validateDigestSchedule({ ...valid, hour: '7', days: 'weekdays' })).toEqual({
      ok: true,
      value: { timeZone: 'America/New_York', hour: 7, days: 'weekdays' },
    })
  })

  it('accepts the hour bounds 0 and 23', () => {
    expect(validateDigestSchedule({ ...valid, hour: 0 }).ok).toBe(true)
    expect(validateDigestSchedule({ ...valid, hour: '23' }).ok).toBe(true)
  })

  it.each([['07', 7], [7.0, 7]])('accepts hour %j as %i', (hour, expected) => {
    expect(validateDigestSchedule({ ...valid, hour })).toEqual({ ok: true, value: { ...valid, hour: expected } })
  })

  it('rejects an unknown time zone', () => {
    expect(validateDigestSchedule({ ...valid, timeZone: 'Mars/Base' })).toEqual({
      ok: false,
      error: 'Pick a time zone from the list.',
    })
  })

  it('rejects a missing time zone', () => {
    expect(validateDigestSchedule({ hour: 9, days: 'every_day' })).toEqual({
      ok: false,
      error: 'Pick a time zone from the list.',
    })
  })

  it.each([9.5, 24, -1, '9.5', '24', '', ' ', 'nine', null, Number.NaN, '1e1', ' 7', '007', '7.0', '+7'])('rejects hour %j', (hour) => {
    expect(validateDigestSchedule({ ...valid, hour })).toEqual({
      ok: false,
      error: 'Pick an hour between 00:00 and 23:00.',
    })
  })

  it.each(['monthly', '', null, 'Every day'])('rejects days %j', (days) => {
    expect(validateDigestSchedule({ ...valid, days })).toEqual({
      ok: false,
      error: 'Pick Every day or Weekdays.',
    })
  })

  it.each([null, undefined, 'schedule', 9, []])('rejects non-object input %j', (raw) => {
    const result = validateDigestSchedule(raw)
    expect(result.ok).toBe(false)
  })
})

describe('constants', () => {
  it('defaults to 09:00 every day in New York', () => {
    expect(DEFAULT_DIGEST_SCHEDULE).toEqual({ timeZone: 'America/New_York', hour: 9, days: 'every_day' })
    expect(validateDigestSchedule(DEFAULT_DIGEST_SCHEDULE).ok).toBe(true)
  })

  it('lists both day options', () => {
    expect(DIGEST_DAYS).toEqual(['every_day', 'weekdays'])
  })

  it('lists every supported time zone plus UTC exactly once', () => {
    expect(DIGEST_TIME_ZONES.filter((tz) => tz === 'UTC')).toHaveLength(1)
    expect(DIGEST_TIME_ZONES).toContain('America/New_York')
    expect(DIGEST_TIME_ZONES).toContain('Pacific/Auckland')
    for (const tz of Intl.supportedValuesOf('timeZone')) expect(DIGEST_TIME_ZONES).toContain(tz)
    expect(new Set(DIGEST_TIME_ZONES).size).toBe(DIGEST_TIME_ZONES.length)
  })
})
