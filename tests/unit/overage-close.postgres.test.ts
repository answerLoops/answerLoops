import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

// The month-close job's SQL against real PostgreSQL: which orgs are billed
// for a month, how their replies are counted, and that the ledger holds one
// row per org per month however many runs race. Migration 0109 creates the
// ledger as written.

const state = vi.hoisted(() => ({ getDb: vi.fn() }))
vi.mock('@/lib/db/drizzle', () => ({ getDb: state.getDb }))

const url = process.env.TEST_ACTIVITY_DATABASE_URL
const schema = `overage_close_${randomUUID().replaceAll('-', '')}`
const DEC = { start: new Date('2026-12-01T00:00:00Z'), end: new Date('2027-01-01T00:00:00Z') }

describe.skipIf(!url)('overage month close on PostgreSQL', () => {
  let admin: postgres.Sql
  let client: postgres.Sql
  let q: typeof import('@/lib/db/queries/overage-charges')

  beforeAll(async () => {
    admin = postgres(url!, { max: 1, onnotice: () => {} })
    await admin`CREATE SCHEMA ${admin(schema)}`
    client = postgres(url!, {
      max: 6,
      prepare: false,
      onnotice: () => {},
      connection: { search_path: `${schema},pg_catalog`, statement_timeout: 10_000 },
    })
    state.getDb.mockReturnValue(drizzle(client))
    await client`CREATE TABLE orgs (id serial primary key, name text)`
    await client`CREATE TABLE subscriptions (
      id serial primary key, org_id int not null unique, plan_id text not null, status text not null,
      stripe_customer_id text, stripe_subscription_id text unique, current_period_end text
    )`
    await client`CREATE TABLE tickets (id serial primary key, org_id int not null, created_at text not null default now()::text)`
    await client`CREATE TABLE ai_assessments (id serial primary key, ticket_id int not null, auto_deflected int not null default 0)`
    await client`CREATE TABLE api_generations (
      id serial primary key, org_id int not null, high_confidence int not null default 0, created_at text not null default now()::text
    )`
    await client.unsafe(await readFile('drizzle/0109_pro_overage_billing.sql', 'utf8'))
    q = await import('@/lib/db/queries/overage-charges')
  })

  afterAll(async () => {
    await client?.end()
    if (admin) {
      await admin`DROP SCHEMA IF EXISTS ${admin(schema)} CASCADE`
      await admin.end()
    }
  })

  beforeEach(async () => {
    await client`TRUNCATE overage_charges, billing_alerts, subscriptions, tickets, ai_assessments, api_generations, orgs RESTART IDENTITY CASCADE`
  })

  async function org(id: number, plan: string, status: string, extra: { periodEnd?: string; stripeSub?: string | null; paidStartedAt?: string } = {}) {
    await client`INSERT INTO orgs (id, name) VALUES (${id}, ${'org ' + id})`
    await client`INSERT INTO subscriptions (org_id, plan_id, status, stripe_customer_id, stripe_subscription_id, current_period_end, paid_started_at)
      VALUES (${id}, ${plan}, ${status}, ${'cus_' + id}, ${extra.stripeSub === undefined ? 'sub_' + id : extra.stripeSub}, ${extra.periodEnd ?? null}, ${extra.paidStartedAt ?? null})`
  }

  it('selects paying and recently canceled Pro orgs, and skips the rest', async () => {
    await org(1, 'pro', 'active')
    await org(2, 'pro', 'past_due')
    // canceled mid-month is still charged
    await org(3, 'pro', 'canceled', { periodEnd: '2026-12-15T00:00:00.000Z' })
    // canceled before the month began
    await org(4, 'pro', 'canceled', { periodEnd: '2026-11-20T00:00:00.000Z' })
    // org moved to enterprise is skipped
    await org(5, 'enterprise', 'active')
    await org(6, 'standard', 'active')
    // an app trial has no Stripe subscription
    await org(7, 'pro', 'trialing', { stripeSub: null })
    const rows = await q.listOverageCandidates(['pro'], DEC.start)
    expect(rows.map((r) => r.orgId).sort()).toEqual([1, 2, 3])
  })

  it('counts replies inside the month only, as timestamps', async () => {
    await org(1, 'pro', 'active')
    await client`INSERT INTO api_generations (org_id, high_confidence, created_at) VALUES
      (1, 1, '2026-12-01 00:00:00+00'), (1, 1, '2026-12-31 23:59:59+00'), (1, 0, '2026-12-10 00:00:00+00'),
      (1, 1, '2026-11-30 23:59:59+00'), (1, 1, '2027-01-01 00:00:00+00')`
    await client`INSERT INTO tickets (org_id, created_at) VALUES (1, '2026-12-05T10:00:00.000Z'), (1, '2027-01-02T10:00:00.000Z')`
    await client`INSERT INTO ai_assessments (ticket_id, auto_deflected) VALUES (1, 1), (2, 1)`
    expect(await q.countDeflectionsBetween(1, DEC.start, DEC.end)).toBe(3)
    // From a mid-month paid start, earlier replies are left out.
    expect(await q.countDeflectionsBetween(1, new Date('2026-12-02T00:00:00Z'), DEC.end)).toBe(2)
  })

  it('two concurrent runs create one ledger row, and never rewrite its snapshot', async () => {
    await org(1, 'pro', 'active')
    const row = { orgId: 1, period: '2026-12', planId: 'pro', deflections: 3500, included: 3000, overageUnits: 500, blocks: 5, rateCents: 500, amountCents: 2500 }
    await Promise.all(Array.from({ length: 8 }, () => q.insertOverageSnapshot(row)))
    await q.insertOverageSnapshot({ ...row, deflections: 9999, blocks: 70, amountCents: 35000 })
    const rows = await client`SELECT deflections, blocks, amount_cents, status FROM overage_charges`
    expect(rows).toEqual([{ deflections: 3500, blocks: 5, amount_cents: 2500, status: 'pending' }])
  })

  it('lists pending rows with their Stripe ids, and leaves the rest', async () => {
    await org(1, 'pro', 'active')
    await org(2, 'pro', 'active')
    const base = { planId: 'pro', deflections: 3500, included: 3000, overageUnits: 500, blocks: 5, rateCents: 500, amountCents: 2500 }
    await q.insertOverageSnapshot({ ...base, orgId: 1, period: '2026-12' })
    await q.insertOverageSnapshot({ ...base, orgId: 2, period: '2026-12' })
    await client`UPDATE overage_charges SET status = 'paid' WHERE org_id = 2`
    const pending = await q.listPendingCharges()
    expect(pending).toHaveLength(1)
    expect(pending[0]).toMatchObject({ orgId: 1, period: '2026-12', blocks: 5, stripeCustomerId: 'cus_1', stripeSubscriptionId: 'sub_1' })
  })

  it('moves a row to invoiced only from pending', async () => {
    await org(1, 'pro', 'active')
    await q.insertOverageSnapshot({ orgId: 1, period: '2026-12', planId: 'pro', deflections: 3500, included: 3000, overageUnits: 500, blocks: 5, rateCents: 500, amountCents: 2500 })
    const [{ id }] = await client<{ id: number }[]>`SELECT id FROM overage_charges`
    await client`UPDATE overage_charges SET status = 'paid'`
    await q.updateOverageCharge(id, { status: 'invoiced', hostedInvoiceUrl: 'https://invoice.test/1' })
    const [after] = await client`SELECT status, hosted_invoice_url FROM overage_charges`
    expect(after).toEqual({ status: 'paid', hosted_invoice_url: 'https://invoice.test/1' })
  })
})
