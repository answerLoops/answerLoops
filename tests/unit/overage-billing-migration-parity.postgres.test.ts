import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { billingAlerts, orgs, overageCharges, subscriptions } from '@/lib/db/schema'

// Migration 0109 (Pro overage billing): the shape rules the runner relies on,
// agreement with lib/db/schema.ts, and the guarantees a second application
// must keep. overage-billing-schema.postgres.test.ts covers the budget, ledger
// uniqueness and alert-claim constraints; this file covers what it does not.

const migrationName = '0109_pro_overage_billing.sql'
const migrationSql = fs.readFileSync(path.resolve('drizzle', migrationName), 'utf8')
const url = process.env.TEST_ACTIVITY_DATABASE_URL

/** Top-level statements with comments stripped; DO $$ ... $$ blocks kept whole. */
function topLevelStatements(sql: string): string[] {
  const body = sql
    .split('\n')
    .filter((l) => !l.trim().startsWith('--'))
    .join('\n')
  const out: string[] = []
  let current = ''
  let inDollar = false
  for (let i = 0; i < body.length; i++) {
    if (body.startsWith('$$', i)) {
      inDollar = !inDollar
      current += '$$'
      i++
      continue
    }
    const ch = body[i]
    if (ch === ';' && !inDollar) {
      if (current.trim()) out.push(current.trim())
      current = ''
      continue
    }
    current += ch
  }
  if (current.trim()) out.push(current.trim())
  return out
}

describe('migration 0109 file shape', () => {
  const stmts = topLevelStatements(migrationSql)

  it('is the only 0109 migration and sorts after 0108', () => {
    const files = fs.readdirSync(path.resolve('drizzle')).filter((f) => f.endsWith('.sql')).sort()
    expect(files.filter((f) => f.startsWith('0109_'))).toEqual([migrationName])
    expect(files.indexOf(migrationName)).toBe(files.findIndex((f) => f.startsWith('0108_')) + 1)
  })

  it('guards every top-level statement so the file can be applied twice', () => {
    expect(stmts.length).toBeGreaterThan(5)
    for (const s of stmts) {
      if (/^DO \$\$/.test(s)) {
        // Each ALTER inside a DO block sits behind an IF NOT EXISTS lookup.
        const alters = s.match(/ALTER TABLE/g) ?? []
        const guards = s.match(/IF NOT EXISTS \(/g) ?? []
        expect(guards.length, `unguarded ALTER in:\n${s}`).toBeGreaterThanOrEqual(alters.length)
        continue
      }
      expect(s, `statement is not idempotent:\n${s}`).toMatch(/IF NOT EXISTS/)
    }
  })

  it('runs the has_payment_method backfill only inside the block that first adds the column', () => {
    const updates = stmts.filter((s) => !/^DO \$\$/.test(s) && /UPDATE subscriptions SET has_payment_method/.test(s))
    expect(updates, 'the backfill must not be a top-level statement').toEqual([])
    const block = stmts.find((s) => /^DO \$\$/.test(s) && s.includes('UPDATE subscriptions SET has_payment_method'))
    expect(block).toBeDefined()
    const guard = block!.indexOf("column_name = 'has_payment_method'")
    const add = block!.indexOf('ADD COLUMN has_payment_method')
    const update = block!.indexOf('UPDATE subscriptions SET has_payment_method = true')
    expect(guard).toBeGreaterThan(-1)
    expect(add).toBeGreaterThan(guard)
    expect(update).toBeGreaterThan(add)
    expect(block!.slice(update)).toMatch(/WHERE stripe_subscription_id IS NOT NULL/)
  })

  it('names every constraint the app and other tests refer to', () => {
    for (const name of [
      'orgs_overage_budget_cents_check',
      'orgs_overage_stop_requires_budget',
      'orgs_trial_reply_allowance_check',
      'overage_charges_org_period_unique',
      'overage_charges_period_check',
      'overage_charges_status_check',
      'billing_alerts_unique',
      'billing_alerts_kind_check',
    ]) {
      expect(migrationSql).toContain(`CONSTRAINT ${name}`)
    }
  })

  it('declares the same unique constraint names in lib/db/schema.ts', () => {
    expect(getTableConfig(overageCharges).uniqueConstraints.map((u) => u.name)).toEqual(['overage_charges_org_period_unique'])
    expect(getTableConfig(billingAlerts).uniqueConstraints.map((u) => u.name)).toEqual(['billing_alerts_unique'])
  })
})

type ColumnFact = { name: string; notNull: boolean; hasDefault: boolean; dataType: string }

/** Postgres type name for a drizzle column, as information_schema reports it. */
function pgType(sqlType: string): string {
  if (sqlType === 'serial' || sqlType === 'integer') return 'integer'
  if (sqlType === 'boolean') return 'boolean'
  if (sqlType === 'text') return 'text'
  if (sqlType === 'timestamp with time zone') return 'timestamp with time zone'
  return sqlType
}

function drizzleColumns(table: PgTable, only?: string[]): ColumnFact[] {
  return getTableConfig(table)
    .columns.filter((c) => !only || only.includes(c.name))
    .map((c) => ({
      name: c.name,
      notNull: c.notNull,
      // serial has an implicit nextval default.
      hasDefault: c.hasDefault || c.getSQLType() === 'serial',
      dataType: pgType(c.getSQLType()),
    }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

describe.skipIf(!url)('migration 0109 on PostgreSQL', () => {
  const schema = `overage_parity_${randomUUID().replaceAll('-', '')}`
  let admin: postgres.Sql
  let client: postgres.Sql

  async function dbColumns(table: string, only?: string[]): Promise<ColumnFact[]> {
    const rows = await client<{ column_name: string; is_nullable: string; column_default: string | null; data_type: string }[]>`
      SELECT column_name, is_nullable, column_default, data_type
      FROM information_schema.columns
      WHERE table_schema = ${schema} AND table_name = ${table}`
    return rows
      .filter((r) => !only || only.includes(r.column_name))
      .map((r) => ({
        name: r.column_name,
        notNull: r.is_nullable === 'NO',
        hasDefault: r.column_default !== null,
        dataType: r.data_type,
      }))
      .sort((a, b) => a.name.localeCompare(b.name))
  }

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
    await client`INSERT INTO orgs (name) VALUES ('paid'), ('later'), ('gone')`
    await client`INSERT INTO subscriptions (org_id, plan_id, stripe_subscription_id) VALUES (1, 'pro', 'sub_paid')`
    await client.unsafe(migrationSql)
  })

  afterAll(async () => {
    await client?.end()
    await admin?.unsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`)
    await admin?.end()
  })

  it('creates the new orgs columns exactly as lib/db/schema.ts declares them', async () => {
    const cols = ['overage_budget_cents', 'overage_stop_at_budget', 'trial_reply_allowance']
    expect(drizzleColumns(orgs, cols)).toHaveLength(3)
    expect(await dbColumns('orgs', cols)).toEqual(drizzleColumns(orgs, cols))
  })

  it('creates the new subscriptions columns exactly as lib/db/schema.ts declares them', async () => {
    const cols = ['paid_started_at', 'has_payment_method']
    expect(drizzleColumns(subscriptions, cols)).toHaveLength(2)
    expect(await dbColumns('subscriptions', cols)).toEqual(drizzleColumns(subscriptions, cols))
  })

  it('creates overage_charges with every column lib/db/schema.ts declares, and no others', async () => {
    expect(await dbColumns('overage_charges')).toEqual(drizzleColumns(overageCharges))
  })

  it('creates billing_alerts with every column lib/db/schema.ts declares, and no others', async () => {
    expect(await dbColumns('billing_alerts')).toEqual(drizzleColumns(billingAlerts))
  })

  it('a second application keeps a card flag the webhook has since cleared, and never marks a later subscription', async () => {
    // After the first application the webhook records that sub_paid lost its
    // card, and a new subscription arrives with a Stripe id but no card yet.
    await client`UPDATE subscriptions SET has_payment_method = false WHERE org_id = 1`
    await client`INSERT INTO subscriptions (org_id, plan_id, stripe_subscription_id) VALUES (2, 'pro', 'sub_later')`
    await client.unsafe(migrationSql)
    const rows = await client`SELECT org_id, has_payment_method FROM subscriptions ORDER BY org_id`
    expect(rows).toEqual([
      { org_id: 1, has_payment_method: false },
      { org_id: 2, has_payment_method: false },
    ])
  })

  it('refuses a zero trial reply allowance', async () => {
    await expect(client`UPDATE orgs SET trial_reply_allowance = 0 WHERE id = 1`).rejects.toThrow(/orgs_trial_reply_allowance_check/)
    await client`UPDATE orgs SET trial_reply_allowance = 1 WHERE id = 1`
  })

  it('refuses a ledger period that is not YYYY-MM', async () => {
    for (const period of ['2026-13', '2026-1', '202611', '2026-00']) {
      await expect(
        client`INSERT INTO overage_charges (org_id, period, plan_id) VALUES (1, ${period}, 'pro')`
      ).rejects.toThrow(/overage_charges_period_check/)
    }
  })

  it('refuses a ledger status outside the known set', async () => {
    await expect(
      client`INSERT INTO overage_charges (org_id, period, plan_id, status) VALUES (1, '2026-10', 'pro', 'refunded')`
    ).rejects.toThrow(/overage_charges_status_check/)
    const statuses = ['pending', 'invoiced', 'paid', 'payment_failed', 'void']
    for (const [i, status] of statuses.entries()) {
      await client`INSERT INTO overage_charges (org_id, period, plan_id, status) VALUES (1, ${`2025-0${i + 1}`}, 'pro', ${status})`
    }
  })

  it('refuses an alert kind outside the known set', async () => {
    await expect(
      client`INSERT INTO billing_alerts (org_id, scope, kind, basis) VALUES (1, 'trial', 'budget_50', 1)`
    ).rejects.toThrow(/billing_alerts_kind_check/)
  })

  it('indexes the ledger by Stripe invoice id for the webhook lookup', async () => {
    const [row] = await client`SELECT indexdef FROM pg_indexes WHERE schemaname = ${schema} AND indexname = 'overage_charges_stripe_invoice_idx'`
    expect(row?.indexdef).toMatch(/\(stripe_invoice_id\)/)
  })

  it('removes an org\'s ledger rows and alerts when the org is deleted', async () => {
    await client`INSERT INTO overage_charges (org_id, period, plan_id) VALUES (3, '2026-11', 'pro')`
    await client`INSERT INTO billing_alerts (org_id, scope, kind, basis) VALUES (3, '2026-11', 'cap_90', 100)`
    await client`DELETE FROM orgs WHERE id = 3`
    const [{ charges }] = await client`SELECT COUNT(*)::int AS charges FROM overage_charges WHERE org_id = 3`
    const [{ alerts }] = await client`SELECT COUNT(*)::int AS alerts FROM billing_alerts WHERE org_id = 3`
    expect({ charges, alerts }).toEqual({ charges: 0, alerts: 0 })
  })
})
