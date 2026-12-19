import { beforeEach, describe, expect, it, vi } from 'vitest'

// GET /api/billing/status: the overage section for Pro, and an app trial's
// reply cap never reaching the browser.

const h = vi.hoisted(() => ({
  role: 'owner',
  sub: null as null | Record<string, unknown>,
  usage: { allowed: true, used: 0, limit: 3000 as number | null, planId: 'pro', blockedBy: null as string | null },
  settings: { budgetCents: null as number | null, stopAtBudget: false, hasPaymentMethod: true, trialAllowanceOverride: null as number | null },
  history: [] as Record<string, unknown>[],
}))

vi.mock('@/lib/auth/org', () => ({
  requireOrgAccess: async () => ({ ok: true, orgId: 7, userId: 1, role: h.role, userName: 'Pat' }),
}))
vi.mock('@/lib/db/queries/billing', () => ({ getSubscription: async () => h.sub }))
vi.mock('@/lib/billing/usage', () => ({ checkDeflectionLimit: async () => h.usage }))
vi.mock('@/lib/db/drizzle', () => ({ getDb: () => ({}) }))
vi.mock('@/lib/db/queries/overage-settings', () => ({ getOverageSettings: async () => h.settings }))
vi.mock('@/lib/db/queries/overage-charges', () => ({ listRecentCharges: async () => h.history }))
vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } }))

import { GET } from '@/app/api/billing/status/route'

const status = async () => (await GET()).json()

beforeEach(() => {
  vi.unstubAllEnvs()
  h.role = 'owner'
  h.sub = { planId: 'pro', status: 'active', stripeSubscriptionId: 'sub_1', trialEndsAt: null, cancelAtPeriodEnd: false, currentPeriodEnd: null }
  h.usage = { allowed: true, used: 0, limit: 3000, planId: 'pro', blockedBy: null }
  h.settings = { budgetCents: null, stopAtBudget: false, hasPaymentMethod: true, trialAllowanceOverride: null }
  h.history = []
})

describe('GET /api/billing/status overage', () => {
  it('status reports accrued cost for pro at 4,234', async () => {
    h.usage = { ...h.usage, used: 4234 }
    h.settings = { ...h.settings, budgetCents: 10000, stopAtBudget: true }
    h.history = [{ period: '2026-11', amountCents: 2500, status: 'paid', hostedInvoiceUrl: 'https://invoice.test/1' }]
    const body = await status()
    expect(body.overage).toEqual({
      softCap: true,
      overUnits: 1234,
      accruedCents: 6500,
      budgetCents: 10000,
      stopAtBudget: true,
      hasPaymentMethod: true,
      editable: true,
      blockedBy: null,
      history: [{ period: '2026-11', amountCents: 2500, status: 'paid', invoiceUrl: 'https://invoice.test/1' }],
    })
  })

  it('reports nothing accrued under the allowance', async () => {
    h.usage = { ...h.usage, used: 2999 }
    const body = await status()
    expect(body.overage).toMatchObject({ overUnits: 0, accruedCents: 0 })
  })

  it('is read-only for anyone but the owner', async () => {
    h.role = 'admin'
    expect((await status()).overage.editable).toBe(false)
  })

  it('says when the budget has stopped replies', async () => {
    h.usage = { ...h.usage, used: 4000, allowed: false, blockedBy: 'budget' }
    expect((await status()).overage.blockedBy).toBe('budget')
  })

  it('has no overage section on a plan without overage', async () => {
    h.sub = { ...h.sub, planId: 'standard' }
    h.usage = { ...h.usage, planId: 'standard', limit: 500 }
    expect((await status()).overage).toBeNull()
  })

  it('status hides trial limit', async () => {
    vi.stubEnv('TRIAL_AI_REPLY_LIMIT', '4321')
    h.sub = { planId: 'enterprise', status: 'trialing', stripeSubscriptionId: null, trialEndsAt: '2026-12-20T00:00:00.000Z', cancelAtPeriodEnd: false, currentPeriodEnd: null }
    h.usage = { allowed: true, used: 120, limit: 4321, planId: 'enterprise', blockedBy: null }
    const res = await GET()
    const text = await res.text()
    const body = JSON.parse(text)
    expect(body.limit).toBeNull()
    expect(body.overage).toBeNull()
    expect(body.isAppTrial).toBe(true)
    expect(text).not.toContain('4321')
    expect(text).not.toContain('4,321')
  })

  it('a trial stopped at its cap says so without the number', async () => {
    h.sub = { planId: 'enterprise', status: 'trialing', stripeSubscriptionId: null, trialEndsAt: null, cancelAtPeriodEnd: false, currentPeriodEnd: null }
    h.usage = { allowed: false, used: 4321, limit: 4321, planId: 'enterprise', blockedBy: 'trial' }
    const body = await status()
    expect(body.limit).toBeNull()
    expect(body.trialRepliesPaused).toBe(true)
  })
})
