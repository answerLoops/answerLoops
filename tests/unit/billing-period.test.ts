import { afterEach, describe, expect, it, vi } from 'vitest'
import { periodBounds, usagePeriodStart, utcMonthStart } from '@/lib/billing/period'

afterEach(() => {
  vi.unstubAllEnvs()
})

const paid = (paidStartedAt: string | null) => ({
  status: 'active',
  stripeSubscriptionId: 'sub_1',
  currentPeriodStart: '2026-12-20T10:00:00.000Z',
  paidStartedAt,
})

describe('utcMonthStart', () => {
  it('counts by UTC month regardless of process TZ', () => {
    vi.stubEnv('TZ', 'Asia/Karachi')
    // 00:30 on Dec 1 in UTC+5 is still Nov 30 in UTC.
    expect(utcMonthStart(new Date('2026-12-01T00:30:00+05:00')).toISOString()).toBe('2026-11-01T00:00:00.000Z')
    vi.stubEnv('TZ', 'America/Los_Angeles')
    expect(utcMonthStart(new Date('2026-12-01T03:00:00Z')).toISOString()).toBe('2026-12-01T00:00:00.000Z')
  })
})

describe('usagePeriodStart', () => {
  const now = new Date('2026-12-22T12:00:00Z')

  it('period starts at paid start in conversion month', () => {
    expect(usagePeriodStart(paid('2026-12-20T10:00:00.000Z'), now).toISOString()).toBe('2026-12-20T10:00:00.000Z')
  })

  it('previous-month conversion uses month start', () => {
    expect(usagePeriodStart(paid('2026-11-20T10:00:00.000Z'), now).toISOString()).toBe('2026-12-01T00:00:00.000Z')
  })

  it('uses the month start when the paid start is unknown', () => {
    expect(usagePeriodStart(paid(null), now).toISOString()).toBe('2026-12-01T00:00:00.000Z')
    expect(usagePeriodStart(null, now).toISOString()).toBe('2026-12-01T00:00:00.000Z')
  })

  it('app trial uses trial start', () => {
    const trial = { status: 'trialing', stripeSubscriptionId: null, currentPeriodStart: '2026-11-28T09:00:00.000Z', paidStartedAt: null }
    expect(usagePeriodStart(trial, now).toISOString()).toBe('2026-11-28T09:00:00.000Z')
  })
})

describe('periodBounds', () => {
  it('spans the UTC calendar month', () => {
    const { start, end } = periodBounds('2026-02')
    expect(start.toISOString()).toBe('2026-02-01T00:00:00.000Z')
    expect(end.toISOString()).toBe('2026-03-01T00:00:00.000Z')
    expect(periodBounds('2026-12').end.toISOString()).toBe('2027-01-01T00:00:00.000Z')
  })

  it('rejects a malformed period', () => {
    expect(() => periodBounds('2026-13')).toThrow()
  })
})
