import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

// Applies drizzle/0109_pro_overage_billing.sql to a throwaway schema and checks
// the constraints the overage ledger and alerts rely on.

const url = process.env.TEST_ACTIVITY_DATABASE_URL
const schema = `overage_${randomUUID().replaceAll('-', '')}`

describe.skipIf(!url)('overage billing schema on PostgreSQL', () => {
  let admin: postgres.Sql
  let client: postgres.Sql

  beforeAll(async () => {
    admin = postgres(url!, { max: 1, onnotice: () => {} })
    await admin`CREATE SCHEMA ${admin(schema)}`
    client = postgres(url!, {
      max: 1,
      prepare: false,
      onnotice: () => {},
      connection: { search_path: `${schema},pg_catalog`, application_name: schema },
    })
    await client`CREATE TABLE orgs (id serial primary key, name text not null)`
    await client`CREATE TABLE subscriptions (
      id serial primary key,
      org_id integer not null unique references orgs(id),
      plan_id text not null,
      status text not null default 'active',
      stripe_subscription_id text unique
    )`
    await client`INSERT INTO orgs (name) VALUES ('paid'), ('trial'), ('other')`
    await client`INSERT INTO subscriptions (org_id, plan_id, status, stripe_subscription_id)
      VALUES (1, 'pro', 'active', 'sub_paid'), (2, 'enterprise', 'trialing', NULL)`

    const migration = await readFile('drizzle/0109_pro_overage_billing.sql', 'utf8')
    await client.unsafe(migration)
    // The runner may apply a file twice; it must stay valid.
    await client.unsafe(migration)
  })

  afterAll(async () => {
    await client?.end()
    await admin?.unsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`)
    await admin?.end()
  })

  it('refuses a stop without a budget', async () => {
    await expect(
      client`UPDATE orgs SET overage_stop_at_budget = true, overage_budget_cents = NULL WHERE id = 1`
    ).rejects.toThrow(/orgs_overage_stop_requires_budget/)
  })

  it('refuses a negative budget', async () => {
    await expect(
      client`UPDATE orgs SET overage_budget_cents = -1 WHERE id = 1`
    ).rejects.toThrow(/orgs_overage_budget_cents_check/)
  })

  it('accepts a budget with the stop on', async () => {
    await client`UPDATE orgs SET overage_budget_cents = 5000, overage_stop_at_budget = true WHERE id = 1`
    const [row] = await client`SELECT overage_budget_cents, overage_stop_at_budget, trial_reply_allowance FROM orgs WHERE id = 1`
    expect(row).toEqual({ overage_budget_cents: 5000, overage_stop_at_budget: true, trial_reply_allowance: null })
  })

  it('allows one ledger row per org and period', async () => {
    await client`INSERT INTO overage_charges (org_id, period, plan_id) VALUES (1, '2026-11', 'pro')`
    const [row] = await client`SELECT status FROM overage_charges WHERE org_id = 1`
    expect(row.status).toBe('pending')
    await expect(
      client`INSERT INTO overage_charges (org_id, period, plan_id) VALUES (1, '2026-11', 'pro')`
    ).rejects.toThrow(/duplicate key/)
  })

  it('claims an alert once per scope, kind and basis', async () => {
    await client`INSERT INTO billing_alerts (org_id, scope, kind, basis) VALUES (1, '2026-12', 'budget_75', 5000)`
    await expect(
      client`INSERT INTO billing_alerts (org_id, scope, kind, basis) VALUES (1, '2026-12', 'budget_75', 5000)`
    ).rejects.toThrow(/duplicate key/)
    await client`INSERT INTO billing_alerts (org_id, scope, kind, basis) VALUES (1, '2026-12', 'budget_75', 8000)`
    const [{ n }] = await client`SELECT COUNT(*)::int AS n FROM billing_alerts WHERE org_id = 1`
    expect(n).toBe(2)
  })

  it('marks existing paid subscriptions as having a card and app trials as not', async () => {
    const rows = await client`SELECT org_id, has_payment_method, paid_started_at FROM subscriptions ORDER BY org_id`
    expect(rows).toEqual([
      { org_id: 1, has_payment_method: true, paid_started_at: null },
      { org_id: 2, has_payment_method: false, paid_started_at: null },
    ])
  })
})
