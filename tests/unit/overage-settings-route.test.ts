import { beforeEach, describe, expect, it, vi } from 'vitest'

// PATCH /api/billing/overage-settings: the owner sets the monthly overage
// budget (in whole dollars) and whether answers stop when it is reached.

const h = vi.hoisted(() => ({
  access: { ok: true, orgId: 7, userId: 1, role: 'owner', userName: 'Pat' } as Record<string, unknown>,
  sub: null as null | Record<string, unknown>,
  save: vi.fn(),
}))

vi.mock('@/lib/auth/org', () => ({
  requireOrgAccess: vi.fn(async (roles?: string[]) => {
    if (!h.access.ok) return h.access
    if (roles && !roles.includes(h.access.role as string)) return { ok: false, error: 'You do not have permission to do that.' }
    return h.access
  }),
}))
vi.mock('@/lib/db/queries/billing', () => ({ getSubscription: async () => h.sub }))
vi.mock('@/lib/db/queries/overage-settings', () => ({ setOverageSettings: h.save }))
vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } }))

import { PATCH } from '@/app/api/billing/overage-settings/route'

const patch = (body: unknown) =>
  PATCH(new Request('https://app.test/api/billing/overage-settings', { method: 'PATCH', body: JSON.stringify(body) }))

beforeEach(() => {
  h.access = { ok: true, orgId: 7, userId: 1, role: 'owner', userName: 'Pat' }
  h.sub = { planId: 'pro', status: 'active', stripeSubscriptionId: 'sub_1' }
  h.save.mockReset().mockResolvedValue(undefined)
})

describe('PATCH /api/billing/overage-settings', () => {
  it('owner can set budget and stop', async () => {
    const res = await patch({ budgetDollars: 50, stopAtBudget: true })
    expect(res.status).toBe(200)
    expect(h.save).toHaveBeenCalledWith(7, { budgetCents: 5000, stopAtBudget: true })
    expect(await res.json()).toEqual({ budgetCents: 5000, stopAtBudget: true })
  })

  it('clears the budget', async () => {
    expect((await patch({ budgetDollars: null, stopAtBudget: false })).status).toBe(200)
    expect(h.save).toHaveBeenCalledWith(7, { budgetCents: null, stopAtBudget: false })
  })

  it('accepts a $0 budget with the stop on', async () => {
    expect((await patch({ budgetDollars: 0, stopAtBudget: true })).status).toBe(200)
    expect(h.save).toHaveBeenCalledWith(7, { budgetCents: 0, stopAtBudget: true })
  })

  it('admin gets 403', async () => {
    h.access = { ...h.access, role: 'admin' }
    expect((await patch({ budgetDollars: 50, stopAtBudget: true })).status).toBe(403)
    expect(h.save).not.toHaveBeenCalled()
  })

  it('signed out gets 401', async () => {
    h.access = { ok: false, error: 'Unauthorized' }
    expect((await patch({ budgetDollars: 50, stopAtBudget: true })).status).toBe(401)
  })

  it('stop without budget is 400', async () => {
    expect((await patch({ budgetDollars: null, stopAtBudget: true })).status).toBe(400)
    expect(h.save).not.toHaveBeenCalled()
  })

  it.each([[-1], [12.5], [100_001], ['50'], [true]])('budget %s is 400', async (budgetDollars) => {
    expect((await patch({ budgetDollars, stopAtBudget: false })).status).toBe(400)
    expect(h.save).not.toHaveBeenCalled()
  })

  it('a missing or non-boolean stop is 400, and so is a body that is not JSON', async () => {
    expect((await patch({ budgetDollars: 50 })).status).toBe(400)
    expect((await patch({ budgetDollars: 50, stopAtBudget: 'yes' })).status).toBe(400)
    const res = await PATCH(new Request('https://app.test/x', { method: 'PATCH', body: 'not json' }))
    expect(res.status).toBe(400)
  })

  it('trial org gets 409', async () => {
    h.sub = { planId: 'enterprise', status: 'trialing', stripeSubscriptionId: null }
    expect((await patch({ budgetDollars: 50, stopAtBudget: true })).status).toBe(409)
    expect(h.save).not.toHaveBeenCalled()
  })

  it('a plan without overage gets 409', async () => {
    h.sub = { planId: 'standard', status: 'active', stripeSubscriptionId: 'sub_1' }
    expect((await patch({ budgetDollars: 50, stopAtBudget: true })).status).toBe(409)
    h.sub = null
    expect((await patch({ budgetDollars: 50, stopAtBudget: true })).status).toBe(409)
  })
})
