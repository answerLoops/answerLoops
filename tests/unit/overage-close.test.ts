import { beforeEach, describe, expect, it, vi } from 'vitest'

// runOverageClose: which month is closed, how the snapshot is computed, and
// that every pending row is (re)invoiced. Candidate selection and the ledger
// insert run against PostgreSQL in overage-close.postgres.test.ts.

const h = vi.hoisted(() => ({
  candidates: [] as { orgId: number; planId: string; paidStartedAt: string | null }[],
  deflections: new Map<number, number>(),
  pending: [] as Record<string, unknown>[],
  inserted: [] as Record<string, unknown>[],
  countCalls: [] as { orgId: number; from: string; to: string }[],
  invoice: vi.fn(),
}))

vi.mock('@/lib/db/queries/overage-charges', () => ({
  listOverageCandidates: vi.fn(async () => h.candidates),
  countDeflectionsBetween: vi.fn(async (orgId: number, from: Date, to: Date) => {
    h.countCalls.push({ orgId, from: from.toISOString(), to: to.toISOString() })
    return h.deflections.get(orgId) ?? 0
  }),
  insertOverageSnapshot: vi.fn(async (row: Record<string, unknown>) => {
    h.inserted.push(row)
  }),
  listPendingCharges: vi.fn(async () => h.pending),
}))
vi.mock('@/lib/billing/overage-invoice', () => ({ invoiceOverage: h.invoice }))
vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } }))

import { runOverageClose } from '@/lib/billing/overage-close'

const NOW = new Date('2027-01-01T02:00:00Z')

beforeEach(() => {
  h.candidates = []
  h.deflections.clear()
  h.pending = []
  h.inserted.length = 0
  h.countCalls.length = 0
  h.invoice.mockReset().mockResolvedValue('invoiced')
})

describe('runOverageClose', () => {
  it('snapshot rounds up to blocks', async () => {
    h.candidates = [
      { orgId: 1, planId: 'pro', paidStartedAt: null },
      { orgId: 2, planId: 'pro', paidStartedAt: null },
      { orgId: 3, planId: 'pro', paidStartedAt: null },
    ]
    h.deflections.set(1, 3001).set(2, 4234).set(3, 3000)
    const result = await runOverageClose(NOW)
    expect(h.inserted).toEqual([
      { orgId: 1, period: '2026-12', planId: 'pro', deflections: 3001, included: 3000, overageUnits: 1, blocks: 1, rateCents: 500, amountCents: 500 },
      { orgId: 2, period: '2026-12', planId: 'pro', deflections: 4234, included: 3000, overageUnits: 1234, blocks: 13, rateCents: 500, amountCents: 6500 },
    ])
    expect(result.considered).toBe(3)
  })

  it('counts the closed UTC month', async () => {
    h.candidates = [{ orgId: 1, planId: 'pro', paidStartedAt: null }]
    await runOverageClose(NOW)
    expect(h.countCalls).toEqual([{ orgId: 1, from: '2026-12-01T00:00:00.000Z', to: '2027-01-01T00:00:00.000Z' }])
  })

  it('snapshot excludes trial replies', async () => {
    h.candidates = [{ orgId: 1, planId: 'pro', paidStartedAt: '2026-12-20T10:00:00.000Z' }]
    await runOverageClose(NOW)
    expect(h.countCalls[0].from).toBe('2026-12-20T10:00:00.000Z')
  })

  it('a paid start before the month changes nothing', async () => {
    h.candidates = [{ orgId: 1, planId: 'pro', paidStartedAt: '2026-10-02T00:00:00.000Z' }]
    await runOverageClose(NOW)
    expect(h.countCalls[0].from).toBe('2026-12-01T00:00:00.000Z')
  })

  it('waits an hour after the month closes before taking the snapshot', async () => {
    h.candidates = [{ orgId: 1, planId: 'pro', paidStartedAt: null }]
    h.deflections.set(1, 5000)
    await runOverageClose(new Date('2027-01-01T00:30:00Z'))
    // Still closes November, which is long over; December waits.
    expect(h.countCalls[0]).toMatchObject({ from: '2026-11-01T00:00:00.000Z', to: '2026-12-01T00:00:00.000Z' })
  })

  it('invoices every pending row, including older months', async () => {
    h.pending = [{ id: 1, period: '2026-11' }, { id: 2, period: '2026-12' }]
    h.invoice.mockResolvedValueOnce('invoiced').mockResolvedValueOnce('failed')
    const result = await runOverageClose(NOW)
    expect(h.invoice).toHaveBeenCalledTimes(2)
    expect(result).toMatchObject({ invoiced: 1, failed: 1, retryPending: true })
  })

  it('reports nothing to retry when every invoice went out', async () => {
    h.pending = [{ id: 1, period: '2026-12' }]
    expect(await runOverageClose(NOW)).toMatchObject({ invoiced: 1, failed: 0, retryPending: false })
  })
})
