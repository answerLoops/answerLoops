import { describe, expect, it } from 'vitest'
import {
  DEFAULT_DIGEST_SCHEDULE,
  DIGEST_DAYS,
  DIGEST_SEND_HOUR,
  DIGEST_SEND_MINUTE,
  DIGEST_SEND_TIME_LABEL,
  DIGEST_TIME_ZONE,
  digestDue,
  digestSendTimeAtOrBefore,
  nextDigestCheckAt,
  validateDigestDays,
} from '@/lib/digest/schedule'

const at = (iso: string) => new Date(iso)
const everyDay = { days: 'every_day' } as const
const weekdays = { days: 'weekdays' } as const

/** The wall-clock time in New York at `instant`, as 'YYYY-MM-DD HH:MM:SS'. */
function newYork(instant: Date): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York',
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
      .formatToParts(instant)
      .map((p) => [p.type, p.value]),
  )
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second}`
}

describe('digestDue', () => {
  it('is due at 8:45 in New York on a weekday', () => {
    // 13:45Z on 7 Dec is 08:45 EST.
    expect(digestDue(at('2026-12-07T13:45:00Z'), everyDay)).toEqual({ due: true, localDate: '2026-12-07' })
  })

  it('is not due one second before 8:45', () => {
    expect(digestDue(at('2026-12-07T13:44:59Z'), everyDay)).toEqual({ due: false, localDate: '2026-12-07' })
  })

  it('is not due at 8:00, so the minute counts and not only the hour', () => {
    expect(digestDue(at('2026-12-07T13:00:00Z'), everyDay).due).toBe(false)
  })

  it('stays due for a late sweep later the same New York day', () => {
    // 03:30Z on 8 Dec is 22:30 on 7 Dec in New York.
    expect(digestDue(at('2026-12-08T03:30:00Z'), everyDay)).toEqual({ due: true, localDate: '2026-12-07' })
  })

  it('reads summer time: 8:45 EDT is 12:45Z', () => {
    expect(digestDue(at('2026-07-15T12:45:00Z'), everyDay)).toEqual({ due: true, localDate: '2026-07-15' })
    expect(digestDue(at('2026-07-15T12:44:00Z'), everyDay).due).toBe(false)
  })

  it('reads the spring-forward day in EDT', () => {
    // 8 Mar 2026: clocks jump from 02:00 EST to 03:00 EDT.
    expect(digestDue(at('2026-03-08T12:44:59Z'), everyDay).due).toBe(false)
    expect(digestDue(at('2026-03-08T12:45:00Z'), everyDay)).toEqual({ due: true, localDate: '2026-03-08' })
  })

  it('reads the fall-back day in EST', () => {
    // 1 Nov 2026: clocks fall back from 02:00 EDT to 01:00 EST.
    expect(digestDue(at('2026-11-01T13:44:59Z'), everyDay).due).toBe(false)
    expect(digestDue(at('2026-11-01T13:45:00Z'), everyDay)).toEqual({ due: true, localDate: '2026-11-01' })
  })

  it('gives both repeats of the fall-back hour the same local date', () => {
    // 01:30 EDT is 05:30Z, 01:30 EST is 06:30Z.
    expect(digestDue(at('2026-11-01T05:30:00Z'), everyDay)).toEqual({ due: false, localDate: '2026-11-01' })
    expect(digestDue(at('2026-11-01T06:30:00Z'), everyDay)).toEqual({ due: false, localDate: '2026-11-01' })
  })

  it('is not due on a Saturday for weekdays only', () => {
    // 14:30Z on Sat 5 Dec is 09:30 EST, so only the weekday rule holds it back.
    expect(digestDue(at('2026-12-05T14:30:00Z'), weekdays)).toEqual({ due: false, localDate: '2026-12-05' })
  })

  it('is due on a Saturday for every day', () => {
    expect(digestDue(at('2026-12-05T14:30:00Z'), everyDay).due).toBe(true)
  })

  it('is due on a weekday for weekdays only', () => {
    expect(digestDue(at('2026-12-07T14:00:00Z'), weekdays).due).toBe(true)
  })

  it('applies the weekday rule in New York, not UTC', () => {
    // 02:00Z on Sat 12 Dec is 21:00 on Fri 11 Dec in New York.
    expect(digestDue(at('2026-12-12T02:00:00Z'), weekdays)).toEqual({ due: true, localDate: '2026-12-11' })
    // 02:00Z on Mon 7 Dec is 21:00 on Sun 6 Dec in New York.
    expect(digestDue(at('2026-12-07T02:00:00Z'), weekdays)).toEqual({ due: false, localDate: '2026-12-06' })
  })
})

describe('nextDigestCheckAt', () => {
  describe('on the spring-forward day, 8 Mar 2026 (8:45 EDT is 12:45Z)', () => {
    it('gives 8:45 that day from 8:44:59', () => {
      expect(nextDigestCheckAt(at('2026-03-08T12:44:59Z'))).toEqual(at('2026-03-08T12:45:00Z'))
    })

    it('gives 8:45 the next day from exactly 8:45:00', () => {
      expect(nextDigestCheckAt(at('2026-03-08T12:45:00Z'))).toEqual(at('2026-03-09T12:45:00Z'))
    })

    it('gives 8:45 the next day from 8:45:01', () => {
      expect(nextDigestCheckAt(at('2026-03-08T12:45:01Z'))).toEqual(at('2026-03-09T12:45:00Z'))
    })

    it('gives 8:45 EDT from UTC midnight, which is 19:00 EST the evening before', () => {
      expect(nextDigestCheckAt(at('2026-03-08T00:00:00Z'))).toEqual(at('2026-03-08T12:45:00Z'))
    })

    it('gives 8:45 EDT from just before the clocks jump', () => {
      // 06:59Z is 01:59 EST.
      expect(nextDigestCheckAt(at('2026-03-08T06:59:00Z'))).toEqual(at('2026-03-08T12:45:00Z'))
    })

    it('is 23 hours after 8:45 EST the day before', () => {
      expect(nextDigestCheckAt(at('2026-03-07T13:45:00Z'))).toEqual(at('2026-03-08T12:45:00Z'))
    })
  })

  describe('on the fall-back day, 1 Nov 2026 (8:45 EST is 13:45Z)', () => {
    it('gives 8:45 that day from 8:44:59', () => {
      expect(nextDigestCheckAt(at('2026-11-01T13:44:59Z'))).toEqual(at('2026-11-01T13:45:00Z'))
    })

    it('gives 8:45 the next day from exactly 8:45:00', () => {
      expect(nextDigestCheckAt(at('2026-11-01T13:45:00Z'))).toEqual(at('2026-11-02T13:45:00Z'))
    })

    it('gives 8:45 the next day from 8:45:01', () => {
      expect(nextDigestCheckAt(at('2026-11-01T13:45:01Z'))).toEqual(at('2026-11-02T13:45:00Z'))
    })

    it('gives 8:45 EST from UTC midnight, which is 20:00 EDT the evening before', () => {
      expect(nextDigestCheckAt(at('2026-11-01T00:00:00Z'))).toEqual(at('2026-11-01T13:45:00Z'))
    })

    it('gives the same answer from both repeats of 01:30', () => {
      expect(nextDigestCheckAt(at('2026-11-01T05:30:00Z'))).toEqual(at('2026-11-01T13:45:00Z'))
      expect(nextDigestCheckAt(at('2026-11-01T06:30:00Z'))).toEqual(at('2026-11-01T13:45:00Z'))
    })

    it('is 25 hours after 8:45 EDT the day before', () => {
      expect(nextDigestCheckAt(at('2026-10-31T12:45:00Z'))).toEqual(at('2026-11-01T13:45:00Z'))
    })
  })

  it('rolls over the end of a month and a year', () => {
    expect(nextDigestCheckAt(at('2026-12-31T14:00:00Z'))).toEqual(at('2027-01-01T13:45:00Z'))
    expect(nextDigestCheckAt(at('2026-02-28T14:00:00Z'))).toEqual(at('2026-03-01T13:45:00Z'))
  })

  it('gives a weekend day too: the runner applies the weekday rule', () => {
    // Fri 4 Dec after the send time: next is Sat 5 Dec.
    expect(nextDigestCheckAt(at('2026-12-04T15:00:00Z'))).toEqual(at('2026-12-05T13:45:00Z'))
  })

  it('is always the next 8:45:00 in New York, strictly later, every 7 hours through 2026 and 2027', () => {
    const start = at('2026-01-01T00:00:00Z').getTime()
    const end = at('2028-01-01T00:00:00Z').getTime()
    for (let t = start; t < end; t += 7 * 60 * 60 * 1000 + 13 * 1000) {
      const now = new Date(t)
      const next = nextDigestCheckAt(now)
      expect(next.getTime()).toBeGreaterThan(t)
      expect(newYork(next).slice(11)).toBe('08:45:00')
      // Nothing earlier than `next` and later than `now` is 8:45:00.
      expect(next.getTime() - t).toBeLessThanOrEqual(25 * 60 * 60 * 1000)
      expect(digestSendTimeAtOrBefore(new Date(next.getTime() - 1)).getTime()).toBeLessThanOrEqual(t)
      // And it lines up with digestDue: due from `next` on, not a second before.
      expect(digestDue(next, everyDay).due).toBe(true)
      expect(digestDue(new Date(next.getTime() - 1000), everyDay).due).toBe(false)
    }
  })
})

describe('digestSendTimeAtOrBefore', () => {
  it('gives today at 8:45 from exactly 8:45 and after', () => {
    expect(digestSendTimeAtOrBefore(at('2026-12-07T13:45:00Z'))).toEqual(at('2026-12-07T13:45:00Z'))
    expect(digestSendTimeAtOrBefore(at('2026-12-07T23:00:00Z'))).toEqual(at('2026-12-07T13:45:00Z'))
  })

  it('gives yesterday at 8:45 from before 8:45', () => {
    expect(digestSendTimeAtOrBefore(at('2026-12-07T13:44:59Z'))).toEqual(at('2026-12-06T13:45:00Z'))
  })

  it('crosses the DST changes', () => {
    // Before 8:45 on 8 Mar 2026: 8:45 EST on 7 Mar.
    expect(digestSendTimeAtOrBefore(at('2026-03-08T12:00:00Z'))).toEqual(at('2026-03-07T13:45:00Z'))
    // Before 8:45 on 1 Nov 2026: 8:45 EDT on 31 Oct.
    expect(digestSendTimeAtOrBefore(at('2026-11-01T13:00:00Z'))).toEqual(at('2026-10-31T12:45:00Z'))
  })

  it('rolls back over the start of a month and a year', () => {
    expect(digestSendTimeAtOrBefore(at('2027-01-01T05:00:00Z'))).toEqual(at('2026-12-31T13:45:00Z'))
  })
})

describe('validateDigestDays', () => {
  it.each(['every_day', 'weekdays'])('accepts %j', (days) => {
    expect(validateDigestDays(days)).toEqual({ ok: true, value: days })
  })

  it.each(['monthly', '', null, undefined, 'Every day', 1, {}])('rejects %j', (days) => {
    expect(validateDigestDays(days)).toEqual({ ok: false, error: 'Pick Every day or Weekdays.' })
  })
})

describe('constants', () => {
  it('sends at 8:45 in New York', () => {
    expect(DIGEST_TIME_ZONE).toBe('America/New_York')
    expect(DIGEST_SEND_HOUR).toBe(8)
    expect(DIGEST_SEND_MINUTE).toBe(45)
    expect(DIGEST_SEND_TIME_LABEL).toBe('8:45 AM Eastern')
  })

  it('defaults to every day', () => {
    expect(DEFAULT_DIGEST_SCHEDULE).toEqual({ days: 'every_day' })
  })

  it('lists both day options', () => {
    expect(DIGEST_DAYS).toEqual(['every_day', 'weekdays'])
  })
})
