import { beforeEach, describe, expect, it, vi } from 'vitest'

// Behavioural coverage for the Pro overage controls in lib/billing/usage.ts:
// the owner's budget stop, the reply cap for orgs without a card, the trial's
// reply allowance, the attempt ceilings, and UTC/paid-start periods. Same
// pg-proxy harness as tests/unit/metering-reservation.test.ts, so every
// statement is tagged with the handle (pool or transaction) it ran on.

type Call = { handle: 'pool' | 'tx'; sql: string; params: unknown[] }

const { calls, respond, txOpens } = vi.hoisted(() => ({
  calls: [] as Call[],
  respond: {
    deflections: 0,
    attempts: 0,
    apiGenerations: 0,
    insertId: 4242,
    settings: {
      overage_budget_cents: null as number | null,
      overage_stop_at_budget: false,
      trial_reply_allowance: null as number | null,
      has_payment_method: true,
    },
  },
  txOpens: { count: 0 },
}))

const { getSubscription } = vi.hoisted(() => ({ getSubscription: vi.fn() }))
const { logger } = vi.hoisted(() => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}))

vi.mock('@/lib/db/queries/billing', () => ({ getSubscription }))
vi.mock('@/lib/logger', () => ({ logger }))
// Alerts have their own tests; here they must never touch the database.
const { checkUsageAlerts } = vi.hoisted(() => ({ checkUsageAlerts: vi.fn(async () => {}) }))
vi.mock('@/lib/billing/usage-alerts', () => ({ checkUsageAlerts }))

vi.mock('@/lib/db/drizzle', async () => {
  const { drizzle } = await import('drizzle-orm/pg-proxy')

  function rowsFor(sqlText: string): unknown[] {
    if (sqlText.includes('pg_advisory_xact_lock')) return []
    if (sqlText.includes('overage_budget_cents')) return [{ ...respond.settings }]
    if (sqlText.includes('ai_assessments')) return [{ n: respond.deflections }]
    if (sqlText.includes('FROM api_generations')) return [{ n: respond.attempts }]
    if (sqlText.includes('insert into "api_generations"')) return [[respond.insertId]]
    if (sqlText.includes('count(*)')) return [[respond.apiGenerations]]
    return []
  }

  const handle = (tag: 'pool' | 'tx') =>
    drizzle(async (sqlText: string, params: unknown[]) => {
      calls.push({ handle: tag, sql: sqlText, params })
      return { rows: rowsFor(sqlText) }
    })

  const pooled = handle('pool')
  const tx = handle('tx')
  const db = new Proxy(pooled, {
    get(target, prop, receiver) {
      if (prop === 'transaction') {
        return async (cb: (t: unknown) => unknown) => {
          txOpens.count += 1
          return cb(tx)
        }
      }
      const value = Reflect.get(target, prop, receiver)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })

  return { getDb: () => db }
})

await import('drizzle-orm/pg-proxy')
const usage = await import('@/lib/billing/usage')

type Sub = {
  planId: string
  status: string
  stripeSubscriptionId: string | null
  currentPeriodStart: string | null
  paidStartedAt: string | null
  hasPaymentMethod: boolean
}

function onSub(sub: Partial<Sub> & { planId: string }) {
  getSubscription.mockResolvedValue({
    status: 'active',
    stripeSubscriptionId: 'sub_1',
    currentPeriodStart: null,
    paidStartedAt: null,
    hasPaymentMethod: true,
    ...sub,
  })
}

const appTrial = { planId: 'enterprise', status: 'trialing', stripeSubscriptionId: null, currentPeriodStart: '2026-12-02T00:00:00.000Z' }

const find = (needle: string) => calls.filter((c) => c.sql.includes(needle))

beforeEach(() => {
  calls.length = 0
  txOpens.count = 0
  respond.deflections = 0
  respond.attempts = 0
  respond.apiGenerations = 0
  respond.settings = { overage_budget_cents: null, overage_stop_at_budget: false, trial_reply_allowance: null, has_payment_method: true }
  logger.error.mockClear()
  checkUsageAlerts.mockClear()
  vi.unstubAllEnvs()
  vi.stubEnv('DEPLOYMENT_MODE', 'cloud')
  vi.stubEnv('STRIPE_SECRET_KEY', 'stripe-key-for-tests')
  vi.stubEnv('TRIAL_AI_REPLY_LIMIT', '4321')
  vi.useRealTimers()
  onSub({ planId: 'pro' })
})

describe('usage periods', () => {
  it('counts deflections from the paid start in the month a trial converts', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-22T12:00:00Z'), toFake: ['Date'] })
    onSub({ planId: 'pro', paidStartedAt: '2026-12-20T10:00:00.000Z' })
    await usage.reserveGeneration(1)
    const count = find('ai_assessments')[0]
    expect(count.params).toContain('2026-12-20T10:00:00.000Z')
  })

  it('counts from the UTC month start otherwise', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-01T00:30:00+05:00'), toFake: ['Date'] })
    vi.stubEnv('TZ', 'Asia/Karachi')
    await usage.reserveGeneration(1)
    expect(find('ai_assessments')[0].params).toContain('2026-11-01T00:00:00.000Z')
  })
})

function settings(s: Partial<typeof respond.settings>) {
  respond.settings = { ...respond.settings, ...s }
}

async function autoDeflect(orgId = 1): Promise<boolean> {
  const decisions: boolean[] = []
  await usage.reserveAutoDeflect(orgId, async (_tx, autoDeflected) => {
    decisions.push(autoDeflected)
  })
  return decisions[0]
}

describe('owner budget stop', () => {
  it('pro with stop on refuses reply 1,001 over on $50', async () => {
    settings({ overage_budget_cents: 5000, overage_stop_at_budget: true })
    respond.deflections = 3999
    expect(await usage.reserveGeneration(1)).toMatchObject({ granted: true })
    respond.deflections = 4000
    expect(await usage.reserveGeneration(1)).toMatchObject({ granted: false, reason: 'budget-limit' })
    expect(await autoDeflect()).toBe(false)
    expect(await usage.commitDeflection(1, 9)).toBe(false)
  })

  it('pro stop off never refuses', async () => {
    settings({ overage_budget_cents: 5000, overage_stop_at_budget: false })
    respond.deflections = 1_000_000
    expect(await usage.reserveGeneration(1)).toMatchObject({ granted: true })
    expect(await autoDeflect()).toBe(true)
    expect(await usage.commitDeflection(1, 9)).toBe(true)
  })

  it('lowering budget below spend stops the next reply', async () => {
    respond.deflections = 3500
    settings({ overage_budget_cents: 10000, overage_stop_at_budget: true })
    expect(await usage.commitDeflection(1, 9)).toBe(true)
    settings({ overage_budget_cents: 0 })
    expect(await usage.commitDeflection(1, 10)).toBe(false)
  })

  it('reports the budget as the blocker for display', async () => {
    settings({ overage_budget_cents: 500, overage_stop_at_budget: true })
    respond.deflections = 3100
    expect(await usage.checkDeflectionLimit(1)).toMatchObject({ allowed: false, blockedBy: 'budget', limit: 3000 })
  })
})

describe('no card on file', () => {
  it('no-card pro stops at 3,000', async () => {
    settings({ has_payment_method: false })
    respond.deflections = 2999
    expect(await autoDeflect()).toBe(true)
    respond.deflections = 3000
    expect(await autoDeflect()).toBe(false)
    expect(await usage.reserveGeneration(1)).toMatchObject({ granted: false, reason: 'budget-limit' })
  })
})

describe('trial reply allowance', () => {
  beforeEach(() => {
    onSub(appTrial)
  })

  it('app trial stops at env limit', async () => {
    respond.deflections = 4320
    expect(await usage.reserveGeneration(1)).toMatchObject({ granted: true })
    expect(await autoDeflect()).toBe(true)
    respond.deflections = 4321
    expect(await usage.reserveGeneration(1)).toMatchObject({ granted: false, reason: 'trial-limit', limit: 4321 })
    expect(await autoDeflect()).toBe(false)
    expect(await usage.commitDeflection(1, 9)).toBe(false)
    expect(await usage.checkDeflectionLimit(1)).toMatchObject({ allowed: false, blockedBy: 'trial' })
  })

  it('app trial with unset env refuses and logs', async () => {
    vi.stubEnv('TRIAL_AI_REPLY_LIMIT', '')
    expect(await usage.reserveGeneration(1)).toMatchObject({ granted: false, reason: 'trial-limit' })
    expect(await autoDeflect()).toBe(false)
    expect(logger.error).toHaveBeenCalled()
  })

  it('trial override raises the limit', async () => {
    settings({ trial_reply_allowance: 8000 })
    respond.deflections = 5000
    expect(await usage.reserveGeneration(1)).toMatchObject({ granted: true })
    expect(await autoDeflect()).toBe(true)
  })

  it('trial attempt ceiling is 5x allowance', async () => {
    respond.attempts = 21_604
    expect(await usage.reserveGeneration(1)).toMatchObject({ granted: true })
    respond.attempts = 21_605
    expect(await usage.reserveGeneration(1)).toMatchObject({ granted: false, reason: 'attempt-limit', limit: 21_605, trial: true })
  })

  it('counts trial replies from the trial start', async () => {
    await usage.reserveGeneration(1)
    expect(find('ai_assessments')[0].params).toContain('2026-12-02T00:00:00.000Z')
  })
})

describe('attempt ceilings', () => {
  it('soft-cap attempt ceiling grows with deflections', async () => {
    respond.deflections = 4000
    respond.attempts = 19_999
    expect(await usage.reserveGeneration(1)).toMatchObject({ granted: true })
    respond.attempts = 20_000
    const refused = await usage.reserveGeneration(1)
    expect(refused).toMatchObject({ granted: false, reason: 'attempt-limit', limit: 20_000 })
    expect(refused).not.toHaveProperty('trial')
  })

  it('keeps the included allowance as the floor below it', async () => {
    respond.deflections = 10
    respond.attempts = 15_000
    expect(await usage.reserveGeneration(1)).toMatchObject({ granted: false, reason: 'attempt-limit', limit: 15_000 })
  })
})

describe('what stays as it was', () => {
  it('self-hosted unchanged', async () => {
    vi.stubEnv('DEPLOYMENT_MODE', 'self-hosted')
    settings({ has_payment_method: false, overage_budget_cents: 0, overage_stop_at_budget: true })
    respond.deflections = 1_000_000
    expect(await usage.reserveGeneration(1)).toMatchObject({ granted: true })
    expect(find('overage_budget_cents')).toHaveLength(0)
  })

  it('a hard-cap plan never reads overage settings', async () => {
    onSub({ planId: 'standard' })
    respond.deflections = 10
    await usage.reserveGeneration(1)
    await autoDeflect()
    expect(find('overage_budget_cents')).toHaveLength(0)
  })

  it('a paid unlimited plan still skips the lock', async () => {
    onSub({ planId: 'enterprise' })
    expect(await autoDeflect()).toBe(true)
    expect(txOpens.count).toBe(0)
  })

  it('settings are read after the advisory lock, inside the transaction', async () => {
    settings({ overage_budget_cents: 5000, overage_stop_at_budget: true })
    await usage.commitDeflection(1, 9)
    const lock = calls.findIndex((c) => c.sql.includes('pg_advisory_xact_lock'))
    const read = calls.findIndex((c) => c.sql.includes('overage_budget_cents'))
    expect(lock).toBeGreaterThanOrEqual(0)
    expect(read).toBeGreaterThan(lock)
    expect(calls[read].handle).toBe('tx')
  })
})

describe('usage alerts', () => {
  it('checks alerts after a counted reply, on both paths', async () => {
    settings({ overage_budget_cents: 5000, overage_stop_at_budget: true })
    respond.deflections = 3500
    expect(await usage.commitDeflection(1, 9)).toBe(true)
    expect(await autoDeflect()).toBe(true)
    expect(checkUsageAlerts).toHaveBeenCalledTimes(2)
    expect(checkUsageAlerts).toHaveBeenCalledWith(1)
  })

  it('checks alerts when the budget refuses a reply, on every path', async () => {
    // e.g. the owner lowered the budget below this month's spend: nothing is
    // counted any more, so only the refusal can raise the 100% alert
    settings({ overage_budget_cents: 0, overage_stop_at_budget: true })
    respond.deflections = 3000
    expect(await usage.commitDeflection(1, 9)).toBe(false)
    expect(await autoDeflect()).toBe(false)
    expect(await usage.reserveGeneration(1)).toMatchObject({ granted: false, reason: 'budget-limit' })
    expect(checkUsageAlerts).toHaveBeenCalledTimes(3)
    expect(checkUsageAlerts).toHaveBeenCalledWith(1)
  })

  it('does not check alerts for other refusals or an unmetered plan', async () => {
    onSub({ planId: 'standard' })
    respond.deflections = 500
    expect(await usage.commitDeflection(1, 9)).toBe(false)
    expect(await autoDeflect()).toBe(false)
    onSub({ planId: 'enterprise' })
    expect(await autoDeflect()).toBe(true)
    expect(checkUsageAlerts).not.toHaveBeenCalled()
  })

  it('a failing alert check never fails the reply', async () => {
    checkUsageAlerts.mockRejectedValueOnce(new Error('boom'))
    expect(await usage.commitDeflection(1, 9)).toBe(true)
  })
})
