import { randomUUID } from 'node:crypto'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

// The overage budget stop and the period counts, against real PostgreSQL: the
// per-org advisory lock has to hold the budget under concurrent replies, and
// created_at is stored as text, so the period comparison has to be done as
// timestamps for replies on the 1st of the month to count.

const state = vi.hoisted(() => ({ getDb: vi.fn(), getSubscription: vi.fn() }))
vi.mock('@/lib/db/drizzle', () => ({ getDb: state.getDb }))
vi.mock('@/lib/db/queries/billing', () => ({ getSubscription: state.getSubscription }))
vi.mock('@/lib/billing/usage-alerts', () => ({ checkUsageAlerts: vi.fn(async () => {}) }))

const url = process.env.TEST_ACTIVITY_DATABASE_URL
const schema = `overage_${randomUUID().replaceAll('-', '')}`

describe.skipIf(!url)('overage enforcement on PostgreSQL', () => {
  let admin: postgres.Sql
  let client: postgres.Sql
  let usage: typeof import('@/lib/billing/usage')

  beforeAll(async () => {
    admin = postgres(url!, { max: 1, onnotice: () => {} })
    await admin`CREATE SCHEMA ${admin(schema)}`
    client = postgres(url!, {
      max: 10,
      prepare: false,
      onnotice: () => {},
      connection: { search_path: `${schema},pg_catalog`, lock_timeout: 10_000, statement_timeout: 20_000 },
    })
    state.getDb.mockReturnValue(drizzle(client))
    await client`CREATE TABLE orgs (
      id serial primary key, overage_budget_cents int, overage_stop_at_budget boolean not null default false,
      trial_reply_allowance int
    )`
    await client`CREATE TABLE subscriptions (id serial primary key, org_id int not null unique, has_payment_method boolean not null default false)`
    await client`CREATE TABLE tickets (id serial primary key, org_id int not null, created_at text not null default now()::text)`
    await client`CREATE TABLE ai_assessments (id serial primary key, ticket_id int not null, auto_deflected int not null default 0)`
    await client`CREATE TABLE api_generations (
      id serial primary key, org_id int not null, key_id int, high_confidence int not null default 0,
      created_at text not null default now()::text
    )`
    usage = await import('@/lib/billing/usage')
  })

  afterAll(async () => {
    await client?.end()
    if (admin) {
      await admin`DROP SCHEMA IF EXISTS ${admin(schema)} CASCADE`
      await admin.end()
    }
  })

  beforeEach(async () => {
    vi.stubEnv('DEPLOYMENT_MODE', 'cloud')
    vi.stubEnv('STRIPE_SECRET_KEY', 'stripe-key-for-tests')
    await client`TRUNCATE orgs, subscriptions, tickets, ai_assessments, api_generations RESTART IDENTITY`
    await client`INSERT INTO orgs (id, overage_budget_cents, overage_stop_at_budget) VALUES (1, 500, true)`
    await client`INSERT INTO subscriptions (org_id, has_payment_method) VALUES (1, true)`
    state.getSubscription.mockResolvedValue({
      planId: 'pro', status: 'active', stripeSubscriptionId: 'sub_1',
      currentPeriodStart: null, paidStartedAt: null, hasPaymentMethod: true,
    })
  })

  it('concurrent commits never exceed budget', async () => {
    await client`INSERT INTO api_generations (org_id, high_confidence) SELECT 1, 1 FROM generate_series(1, 3000)`

    await Promise.all(
      Array.from({ length: 150 }, async () => {
        const r = await usage.reserveGeneration(1)
        if (r.granted) await usage.commitDeflection(1, r.generationId)
      })
    )

    const [{ n }] = await client<{ n: number }[]>`SELECT count(*)::int AS n FROM api_generations WHERE high_confidence = 1`
    // A $5 budget buys one block of 100 past the 3,000 included.
    expect(n).toBe(3100)
  })

  it('counts replies sent on the 1st of the month', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-01T18:00:00Z'), toFake: ['Date'] })
    try {
      await client`INSERT INTO api_generations (org_id, high_confidence, created_at) VALUES (1, 1, '2026-12-01 10:00:00.5+00')`
      await client`INSERT INTO tickets (org_id, created_at) VALUES (1, '2026-12-01 09:00:00+00')`
      await client`INSERT INTO ai_assessments (ticket_id, auto_deflected) VALUES (1, 1)`
      // Last month's reply stays out.
      await client`INSERT INTO api_generations (org_id, high_confidence, created_at) VALUES (1, 1, '2026-11-30 23:59:59+00')`

      expect(await usage.getMonthlyDeflections(1)).toBe(2)
      const check = await usage.checkDeflectionLimit(1)
      expect(check.used).toBe(2)
    } finally {
      vi.useRealTimers()
    }
  })
})
