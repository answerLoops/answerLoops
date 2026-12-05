import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { getTableColumns, getTableName } from 'drizzle-orm'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { digestDeliveries, digestRuns, kbCanaryQuestions, widgetDailyLimitEvents, widgetLeads } from '@/lib/db/schema'

/**
 * Daily email runs, deliveries, AI Chat limit events and the canary
 * "reported" marker (drizzle/0105) against a real PostgreSQL: one run per
 * workspace per local date, the status CHECKs refuse values the app never
 * writes, one delivery per person per run, deleting a workspace removes all
 * of it, canary alerts that already went out are marked as reported, leads
 * are left alone so any lead nobody was told about reaches the first daily
 * email, and the migration can be applied twice.
 */

const migrationName = '0105_daily_digest_runs.sql'
const migrationPath = path.resolve('drizzle', migrationName)
const migrationSql = fs.existsSync(migrationPath) ? fs.readFileSync(migrationPath, 'utf8') : ''
const statements = (sql: string) => sql.split('--> statement-breakpoint').filter((part) => part.trim())
const url = process.env.TEST_ACTIVITY_DATABASE_URL
const schema = `digest_runs_${randomUUID().replaceAll('-', '')}`

const columnNames = (table: Parameters<typeof getTableColumns>[0]) =>
  Object.values(getTableColumns(table))
    .map((c) => c.name)
    .sort()

describe('daily digest runs migration', () => {
  it('is selected by the PostgreSQL CI job', () => {
    expect(import.meta.url).toMatch(/\.postgres\.test\.ts$/)
    expect(fs.readFileSync('.github/workflows/ci.yml', 'utf8')).toContain('tests/unit/*.postgres.test.ts')
  })

  it('is the only 0105 migration', () => {
    const migrations = fs.readdirSync(path.resolve('drizzle')).filter((f) => f.startsWith('0105_'))
    expect(migrations).toEqual([migrationName])
  })

  it('creates the tables under the names the schema uses', () => {
    for (const table of [digestRuns, digestDeliveries, widgetDailyLimitEvents]) {
      expect(migrationSql).toContain(`CREATE TABLE IF NOT EXISTS ${getTableName(table)} (`)
    }
    expect(getTableName(digestRuns)).toBe('digest_runs')
    expect(getTableName(digestDeliveries)).toBe('digest_deliveries')
    expect(getTableName(widgetDailyLimitEvents)).toBe('widget_daily_limit_events')
  })

  it('adds the canary marker under the name the schema uses', () => {
    expect(getTableColumns(kbCanaryQuestions).driftReportedAt.name).toBe('drift_reported_at')
    expect(migrationSql).toContain(
      'ALTER TABLE kb_canary_questions ADD COLUMN IF NOT EXISTS drift_reported_at TIMESTAMPTZ;'
    )
  })

  it('adds the run ids under the names the schema uses', () => {
    expect(getTableColumns(kbCanaryQuestions).driftReportedRunId.name).toBe('drift_reported_run_id')
    expect(getTableColumns(widgetLeads).digestRunId.name).toBe('digest_run_id')
    expect(getTableColumns(digestRuns).windowEnd.name).toBe('window_end')
    expect(migrationSql).toContain(
      'ALTER TABLE kb_canary_questions ADD COLUMN IF NOT EXISTS drift_reported_run_id INTEGER REFERENCES digest_runs(id) ON DELETE SET NULL;'
    )
    expect(migrationSql).toContain(
      'ALTER TABLE widget_leads ADD COLUMN IF NOT EXISTS digest_run_id INTEGER REFERENCES digest_runs(id) ON DELETE SET NULL;'
    )
  })

  it('leaves widget_leads to the existing notified_at marker', () => {
    expect(migrationSql).not.toMatch(/UPDATE widget_leads/)
  })

  it('separates every statement with a breakpoint', () => {
    // A statement left without a breakpoint would run as part of the one
    // before it, which the migration runner does not expect.
    for (const statement of statements(migrationSql)) {
      const code = statement
        .split('\n')
        .filter((line) => !line.trim().startsWith('--'))
        .join('\n')
        .trim()
      expect(code.length).toBeGreaterThan(0)
      if (!code.startsWith('DO $$')) {
        expect(code.replace(/;\s*$/, '')).not.toContain(';')
      }
    }
  })
})

describe.skipIf(!url)('daily digest runs on PostgreSQL', () => {
  let admin: postgres.Sql
  let client: postgres.Sql
  let preNotifiedAt: Date
  let leadIds: { unsent: number; sent: number }
  let canaryIds: { alerted: number; passing: number; alreadyReported: number }
  let alreadyReportedAt: Date

  beforeAll(async () => {
    admin = postgres(url!, { max: 1, onnotice: () => {} })
    await admin`CREATE SCHEMA ${admin(schema)}`
    client = postgres(url!, {
      prepare: false,
      max: 1,
      onnotice: () => {},
      connection: { search_path: `${schema},public,pg_catalog`, statement_timeout: 8_000 },
    })
    // The tables the migration references, cut down to the columns it touches.
    await client.unsafe(`
      CREATE TABLE orgs (id SERIAL PRIMARY KEY, name TEXT NOT NULL);
      CREATE TABLE users (id SERIAL PRIMARY KEY, email TEXT UNIQUE);
      CREATE TABLE widget_leads (
        id SERIAL PRIMARY KEY,
        org_id INTEGER NOT NULL REFERENCES orgs(id),
        email TEXT NOT NULL,
        notified_at TIMESTAMPTZ
      );
      CREATE TABLE kb_canary_questions (
        id SERIAL PRIMARY KEY,
        org_id INTEGER NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
        question TEXT NOT NULL,
        drift_state TEXT NOT NULL DEFAULT 'new'
      );
    `)

    // Rows that exist before the migration, for the launch cutoff.
    const [org] = await client<{ id: number }[]>`INSERT INTO orgs (name) VALUES ('Before') RETURNING id`
    preNotifiedAt = new Date('2026-01-02T03:04:05Z')
    const [unsent] = await client<{ id: number }[]>`
      INSERT INTO widget_leads (org_id, email) VALUES (${org.id}, 'a@example.com') RETURNING id
    `
    const [sent] = await client<{ id: number }[]>`
      INSERT INTO widget_leads (org_id, email, notified_at)
      VALUES (${org.id}, 'b@example.com', ${preNotifiedAt}) RETURNING id
    `
    leadIds = { unsent: unsent.id, sent: sent.id }
    const [alerted] = await client<{ id: number }[]>`
      INSERT INTO kb_canary_questions (org_id, question, drift_state)
      VALUES (${org.id}, 'q1', 'alerted') RETURNING id
    `
    const [passing] = await client<{ id: number }[]>`
      INSERT INTO kb_canary_questions (org_id, question, drift_state)
      VALUES (${org.id}, 'q2', 'passing') RETURNING id
    `
    canaryIds = { alerted: alerted.id, passing: passing.id, alreadyReported: 0 }

    for (const statement of statements(migrationSql)) {
      await client.unsafe(statement)
    }

    // An alerted canary that is already marked, for the second application.
    alreadyReportedAt = new Date('2026-02-03T04:05:06Z')
    const [reported] = await client<{ id: number }[]>`
      INSERT INTO kb_canary_questions (org_id, question, drift_state, drift_reported_at)
      VALUES (${org.id}, 'q3', 'alerted', ${alreadyReportedAt}) RETURNING id
    `
    canaryIds.alreadyReported = reported.id
  })

  afterAll(async () => {
    if (admin) await admin`DROP SCHEMA IF EXISTS ${admin(schema)} CASCADE`
    await client?.end()
    await admin?.end()
  })

  async function tableColumns(table: string): Promise<string[]> {
    const rows = await client<{ column_name: string }[]>`
      SELECT column_name FROM information_schema.columns
      WHERE table_schema = ${schema} AND table_name = ${table}
      ORDER BY column_name
    `
    return rows.map((r) => r.column_name)
  }

  async function newOrg(name: string): Promise<number> {
    const [org] = await client<{ id: number }[]>`INSERT INTO orgs (name) VALUES (${name}) RETURNING id`
    return org.id
  }

  async function newUser(email: string): Promise<number> {
    const [user] = await client<{ id: number }[]>`INSERT INTO users (email) VALUES (${email}) RETURNING id`
    return user.id
  }

  it('creates the tables with exactly the columns the schema declares', async () => {
    expect(await tableColumns('digest_runs')).toEqual(columnNames(digestRuns))
    expect(await tableColumns('digest_deliveries')).toEqual(columnNames(digestDeliveries))
    expect(await tableColumns('widget_daily_limit_events')).toEqual(columnNames(widgetDailyLimitEvents))
    expect(await tableColumns('kb_canary_questions')).toEqual(
      expect.arrayContaining(['drift_reported_at', 'drift_reported_run_id'])
    )
    expect(await tableColumns('widget_leads')).toContain('digest_run_id')
  })

  it('clears a lead’s and a canary’s run id when the run is deleted, keeping the rows', async () => {
    const orgId = await newOrg('Run ids')
    const [run] = await client<{ id: number }[]>`
      INSERT INTO digest_runs (org_id, local_date) VALUES (${orgId}, '2026-12-04') RETURNING id
    `
    const [lead] = await client<{ id: number }[]>`
      INSERT INTO widget_leads (org_id, email, notified_at, digest_run_id)
      VALUES (${orgId}, 'run-id@example.com', now(), ${run.id}) RETURNING id
    `
    const [canary] = await client<{ id: number }[]>`
      INSERT INTO kb_canary_questions (org_id, question, drift_state, drift_reported_at, drift_reported_run_id)
      VALUES (${orgId}, 'q', 'alerted', now(), ${run.id}) RETURNING id
    `
    await client`DELETE FROM digest_runs WHERE id = ${run.id}`
    const [l] = await client<{ digest_run_id: number | null; notified_at: Date | null }[]>`
      SELECT digest_run_id, notified_at FROM widget_leads WHERE id = ${lead.id}
    `
    const [c] = await client<{ drift_reported_run_id: number | null }[]>`
      SELECT drift_reported_run_id FROM kb_canary_questions WHERE id = ${canary.id}
    `
    expect(l.digest_run_id).toBeNull()
    expect(l.notified_at).toBeInstanceOf(Date)
    expect(c.drift_reported_run_id).toBeNull()
    await expect(
      client`UPDATE widget_leads SET digest_run_id = ${run.id + 1000} WHERE id = ${lead.id}`
    ).rejects.toMatchObject({ code: '23503' })
  })

  it('starts a run building and a delivery pending with no attempts', async () => {
    const orgId = await newOrg('Defaults')
    const userId = await newUser('defaults@example.com')
    const [run] = await client<{ id: number; status: string; counts: unknown; created_at: Date }[]>`
      INSERT INTO digest_runs (org_id, local_date) VALUES (${orgId}, '2026-12-04')
      RETURNING id, status, counts, created_at
    `
    expect(run.status).toBe('building')
    expect(run.counts).toBeNull()
    expect(Math.abs(Date.now() - run.created_at.getTime())).toBeLessThan(5_000)
    const [delivery] = await client<{ status: string; attempts: number; sent_at: Date | null }[]>`
      INSERT INTO digest_deliveries (run_id, user_id) VALUES (${run.id}, ${userId})
      RETURNING status, attempts, sent_at
    `
    expect(delivery).toEqual({ status: 'pending', attempts: 0, sent_at: null })
  })

  it('lets only the first claim of a workspace and local date through', async () => {
    const orgId = await newOrg('Claim')
    const first = await client<{ id: number }[]>`
      INSERT INTO digest_runs (org_id, local_date) VALUES (${orgId}, '2026-12-04')
      ON CONFLICT (org_id, local_date) DO NOTHING RETURNING id
    `
    const second = await client<{ id: number }[]>`
      INSERT INTO digest_runs (org_id, local_date) VALUES (${orgId}, '2026-12-04')
      ON CONFLICT (org_id, local_date) DO NOTHING RETURNING id
    `
    expect(first).toHaveLength(1)
    expect(second).toHaveLength(0)
    const nextDay = await client<{ id: number }[]>`
      INSERT INTO digest_runs (org_id, local_date) VALUES (${orgId}, '2026-12-05')
      ON CONFLICT (org_id, local_date) DO NOTHING RETURNING id
    `
    expect(nextDay).toHaveLength(1)
  })

  it('accepts every run status the app writes and refuses others', async () => {
    const orgId = await newOrg('Run statuses')
    for (const [i, status] of ['building', 'built', 'skipped_empty', 'no_recipients'].entries()) {
      await client`INSERT INTO digest_runs (org_id, local_date, status) VALUES (${orgId}, ${`2026-11-0${i + 1}`}, ${status})`
    }
    await expect(
      client`INSERT INTO digest_runs (org_id, local_date, status) VALUES (${orgId}, '2026-11-09', 'sent')`
    ).rejects.toMatchObject({ code: '23514' })
  })

  it('accepts every delivery status the app writes and refuses others', async () => {
    const orgId = await newOrg('Delivery statuses')
    const [run] = await client<{ id: number }[]>`
      INSERT INTO digest_runs (org_id, local_date) VALUES (${orgId}, '2026-12-04') RETURNING id
    `
    for (const status of ['pending', 'sent', 'failed', 'skipped']) {
      const userId = await newUser(`${status}@example.com`)
      await client`INSERT INTO digest_deliveries (run_id, user_id, status) VALUES (${run.id}, ${userId}, ${status})`
    }
    const userId = await newUser('done@example.com')
    await expect(
      client`INSERT INTO digest_deliveries (run_id, user_id, status) VALUES (${run.id}, ${userId}, 'done')`
    ).rejects.toMatchObject({ code: '23514' })
  })

  it('accepts both limit event kinds and refuses others', async () => {
    const orgId = await newOrg('Limit kinds')
    const rows = await client<{ created_at: Date }[]>`
      INSERT INTO widget_daily_limit_events (org_id, kind, daily_limit, window_reset_at)
      VALUES (${orgId}, 'near', 100, '2026-12-06T00:00:00Z'), (${orgId}, 'reached', 100, '2026-12-06T00:00:00Z')
      RETURNING created_at
    `
    expect(rows).toHaveLength(2)
    await expect(
      client`INSERT INTO widget_daily_limit_events (org_id, kind, daily_limit, window_reset_at) VALUES (${orgId}, 'over', 100, '2026-12-06T00:00:00Z')`
    ).rejects.toMatchObject({ code: '23514' })
  })

  it('keeps one limit event per workspace, kind and counter window, and needs the window', async () => {
    const orgId = await newOrg('Limit windows')
    const otherOrgId = await newOrg('Limit windows elsewhere')
    await client`
      INSERT INTO widget_daily_limit_events (org_id, kind, daily_limit, window_reset_at)
      VALUES (${orgId}, 'reached', 100, '2026-12-06T00:00:00Z')
    `
    // The same kind in the same window, even at another limit, is refused.
    await expect(
      client`INSERT INTO widget_daily_limit_events (org_id, kind, daily_limit, window_reset_at) VALUES (${orgId}, 'reached', 200, '2026-12-06T00:00:00Z')`
    ).rejects.toMatchObject({ code: '23505' })
    // Another window, another kind, or another workspace is a new row.
    await client`
      INSERT INTO widget_daily_limit_events (org_id, kind, daily_limit, window_reset_at)
      VALUES (${orgId}, 'reached', 100, '2026-12-07T00:00:00Z'),
             (${orgId}, 'near', 100, '2026-12-06T00:00:00Z'),
             (${otherOrgId}, 'reached', 100, '2026-12-06T00:00:00Z')
    `
    await expect(
      client`INSERT INTO widget_daily_limit_events (org_id, kind, daily_limit) VALUES (${orgId}, 'near', 100)`
    ).rejects.toMatchObject({ code: '23502' })
  })

  it('refuses a second delivery to the same person for the same run', async () => {
    const orgId = await newOrg('Duplicate delivery')
    const userId = await newUser('twice@example.com')
    const [run] = await client<{ id: number }[]>`
      INSERT INTO digest_runs (org_id, local_date) VALUES (${orgId}, '2026-12-04') RETURNING id
    `
    await client`INSERT INTO digest_deliveries (run_id, user_id) VALUES (${run.id}, ${userId})`
    await expect(
      client`INSERT INTO digest_deliveries (run_id, user_id) VALUES (${run.id}, ${userId})`
    ).rejects.toMatchObject({ code: '23505' })
  })

  it('removes runs, deliveries and limit events with their workspace', async () => {
    const orgId = await newOrg('Deleted')
    const otherOrgId = await newOrg('Kept')
    const userId = await newUser('deleted@example.com')
    const [run] = await client<{ id: number }[]>`
      INSERT INTO digest_runs (org_id, local_date) VALUES (${orgId}, '2026-12-04') RETURNING id
    `
    const [keptRun] = await client<{ id: number }[]>`
      INSERT INTO digest_runs (org_id, local_date) VALUES (${otherOrgId}, '2026-12-04') RETURNING id
    `
    await client`INSERT INTO digest_deliveries (run_id, user_id) VALUES (${run.id}, ${userId}), (${keptRun.id}, ${userId})`
    await client`
      INSERT INTO widget_daily_limit_events (org_id, kind, daily_limit, window_reset_at)
      VALUES (${orgId}, 'reached', 50, '2026-12-06T00:00:00Z'), (${otherOrgId}, 'reached', 50, '2026-12-06T00:00:00Z')
    `

    await client`DELETE FROM orgs WHERE id = ${orgId}`

    const [counts] = await client<{ runs: number; deliveries: number; events: number }[]>`
      SELECT
        (SELECT count(*)::int FROM digest_runs WHERE org_id = ${orgId}) AS runs,
        (SELECT count(*)::int FROM digest_deliveries WHERE run_id = ${run.id}) AS deliveries,
        (SELECT count(*)::int FROM widget_daily_limit_events WHERE org_id = ${orgId}) AS events
    `
    expect(counts).toEqual({ runs: 0, deliveries: 0, events: 0 })
    const [kept] = await client<{ runs: number; deliveries: number; events: number }[]>`
      SELECT
        (SELECT count(*)::int FROM digest_runs WHERE org_id = ${otherOrgId}) AS runs,
        (SELECT count(*)::int FROM digest_deliveries WHERE run_id = ${keptRun.id}) AS deliveries,
        (SELECT count(*)::int FROM widget_daily_limit_events WHERE org_id = ${otherOrgId}) AS events
    `
    expect(kept).toEqual({ runs: 1, deliveries: 1, events: 1 })
  })

  it('removes a person’s deliveries when the person is deleted', async () => {
    const orgId = await newOrg('User deleted')
    const userId = await newUser('gone@example.com')
    const [run] = await client<{ id: number }[]>`
      INSERT INTO digest_runs (org_id, local_date) VALUES (${orgId}, '2026-12-04') RETURNING id
    `
    await client`INSERT INTO digest_deliveries (run_id, user_id) VALUES (${run.id}, ${userId})`
    await client`DELETE FROM users WHERE id = ${userId}`
    const rows = await client`SELECT 1 FROM digest_deliveries WHERE run_id = ${run.id}`
    expect(rows).toHaveLength(0)
  })

  it('leaves leads as they were, so a lead nobody was told about reaches the first daily email', async () => {
    const rows = await client<{ id: number; notified_at: Date | null }[]>`
      SELECT id, notified_at FROM widget_leads WHERE id IN (${leadIds.unsent}, ${leadIds.sent})
    `
    const byId = new Map(rows.map((r) => [r.id, r.notified_at]))
    expect(byId.get(leadIds.unsent)).toBeNull()
    expect(byId.get(leadIds.sent)?.toISOString()).toBe(preNotifiedAt.toISOString())
  })

  it('marks canary alerts that already went out as reported, and no others', async () => {
    const rows = await client<{ id: number; drift_reported_at: Date | null }[]>`
      SELECT id, drift_reported_at FROM kb_canary_questions
      WHERE id IN (${canaryIds.alerted}, ${canaryIds.passing})
    `
    const byId = new Map(rows.map((r) => [r.id, r.drift_reported_at]))
    expect(byId.get(canaryIds.alerted)).toBeInstanceOf(Date)
    expect(byId.get(canaryIds.passing)).toBeNull()
  })

  it('can be applied a second time without moving existing markers', async () => {
    const [before] = await client<{ drift_reported_at: Date }[]>`
      SELECT drift_reported_at FROM kb_canary_questions WHERE id = ${canaryIds.alerted}
    `
    for (const statement of statements(migrationSql)) {
      await client.unsafe(statement)
    }
    const [after] = await client<{ drift_reported_at: Date }[]>`
      SELECT drift_reported_at FROM kb_canary_questions WHERE id = ${canaryIds.alerted}
    `
    expect(after.drift_reported_at.toISOString()).toBe(before.drift_reported_at.toISOString())
    const [lead] = await client<{ notified_at: Date | null }[]>`
      SELECT notified_at FROM widget_leads WHERE id = ${leadIds.unsent}
    `
    expect(lead.notified_at).toBeNull()
    const [reported] = await client<{ drift_reported_at: Date }[]>`
      SELECT drift_reported_at FROM kb_canary_questions WHERE id = ${canaryIds.alreadyReported}
    `
    expect(reported.drift_reported_at.toISOString()).toBe(alreadyReportedAt.toISOString())

    const constraints = await client<{ conname: string }[]>`
      SELECT conname FROM pg_constraint c
      JOIN pg_namespace n ON n.oid = c.connamespace
      WHERE n.nspname = ${schema}
        AND c.conrelid IN (
          'digest_runs'::regclass, 'digest_deliveries'::regclass, 'widget_daily_limit_events'::regclass
        )
        AND c.contype IN ('c', 'u')
      ORDER BY conname
    `
    expect(constraints.map((c) => c.conname)).toEqual([
      'digest_deliveries_run_user_unique',
      'digest_deliveries_status_check',
      'digest_runs_org_local_date_unique',
      'digest_runs_status_check',
      'widget_daily_limit_events_kind_check',
      'widget_daily_limit_events_org_kind_window_unique',
    ])

    const indexes = await client<{ indexname: string }[]>`
      SELECT indexname FROM pg_indexes
      WHERE schemaname = ${schema}
        AND tablename IN (
          'digest_runs', 'digest_deliveries', 'widget_daily_limit_events', 'widget_leads', 'kb_canary_questions'
        )
        AND indexname LIKE 'idx_%'
      ORDER BY indexname
    `
    expect(indexes.map((i) => i.indexname)).toEqual([
      'idx_digest_deliveries_open',
      'idx_digest_runs_org_built',
      'idx_kb_canary_questions_drift_run',
      'idx_widget_daily_limit_events_org',
      'idx_widget_leads_digest_run',
    ])
    // Partial: only rows that carry a run id are indexed.
    const defs = await client<{ indexname: string; indexdef: string }[]>`
      SELECT indexname, indexdef FROM pg_indexes
      WHERE schemaname = ${schema}
        AND indexname IN ('idx_widget_leads_digest_run', 'idx_kb_canary_questions_drift_run')
      ORDER BY indexname
    `
    expect(defs.map((d) => d.indexdef)).toEqual([
      expect.stringMatching(/ON .*kb_canary_questions USING btree \(drift_reported_run_id\) WHERE \(drift_reported_run_id IS NOT NULL\)/),
      expect.stringMatching(/ON .*widget_leads USING btree \(digest_run_id\) WHERE \(digest_run_id IS NOT NULL\)/),
    ])
  })
})
