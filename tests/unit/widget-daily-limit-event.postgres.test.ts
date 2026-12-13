import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import * as dbSchema from '@/lib/db/schema'

/**
 * recordWidgetDailyLimitEvent (lib/widget/usage-limits.ts) against a real
 * PostgreSQL: it writes one widget_daily_limit_events row per workspace,
 * kind and counter window, with the limit in force; a repeat in the same
 * window adds nothing, whether this process remembers it or not; the daily
 * email's limit line counts the rows; and a write that fails is logged instead
 * of thrown, so the chat route that runs it after the response never sees an
 * error.
 */

const h = vi.hoisted(() => ({
  getDb: vi.fn(),
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}))
vi.mock('@/lib/db/drizzle', () => ({ getDb: h.getDb }))
vi.mock('@/lib/logger', () => ({ logger: h.logger }))

const migrationSql = fs.readFileSync(path.resolve('drizzle', '0105_daily_digest_runs.sql'), 'utf8')
const statements = (sql: string) => sql.split('--> statement-breakpoint').filter((part) => part.trim())
const url = process.env.TEST_ACTIVITY_DATABASE_URL
const schema = `widget_limit_event_${randomUUID().replaceAll('-', '')}`

const subject = async () => (await import('@/lib/widget/usage-limits')).recordWidgetDailyLimitEvent
const forget = async () => (await import('@/lib/widget/usage-limits')).resetRecordedDailyLimitWindows()

// Counter windows that end in the future, so the in-process memory keeps them.
const WINDOW_1 = new Date(Date.now() + 6 * 60 * 60_000)
const WINDOW_2 = new Date(WINDOW_1.getTime() + 24 * 60 * 60_000)

describe('widget daily limit events', () => {
  it('is selected by the PostgreSQL CI job', () => {
    expect(import.meta.url).toMatch(/\.postgres\.test\.ts$/)
    expect(fs.readFileSync('.github/workflows/ci.yml', 'utf8')).toContain('tests/unit/*.postgres.test.ts')
  })
})

describe.skipIf(!url)('widget daily limit events on PostgreSQL', () => {
  let admin: postgres.Sql
  let client: postgres.Sql
  let orgId = 0
  let otherOrgId = 0

  const rows = async () =>
    (await client`SELECT org_id, kind, daily_limit, window_reset_at, created_at FROM widget_daily_limit_events ORDER BY id`).map((r) => ({
      orgId: r.org_id as number,
      kind: r.kind as string,
      dailyLimit: r.daily_limit as number,
      windowResetAt: new Date(r.window_reset_at as string | Date).toISOString(),
      createdAt: new Date(r.created_at as string | Date),
    }))

  beforeAll(async () => {
    admin = postgres(url!, { max: 1, onnotice: () => {} })
    await admin`CREATE SCHEMA ${admin(schema)}`
    client = postgres(url!, {
      prepare: false,
      max: 2,
      onnotice: () => {},
      connection: { search_path: `${schema},public,pg_catalog`, statement_timeout: 8_000 },
    })
    h.getDb.mockReturnValue(drizzle(client, { schema: dbSchema }))

    // The tables the migration and the daily email's counts touch, cut down to
    // the columns they use. The events table itself comes from the migration.
    await client.unsafe(`
      CREATE TABLE orgs (id SERIAL PRIMARY KEY, name TEXT NOT NULL, overage_budget_cents INTEGER);
      CREATE TABLE billing_alerts (
        id SERIAL PRIMARY KEY,
        org_id INTEGER NOT NULL REFERENCES orgs(id),
        scope TEXT NOT NULL,
        kind TEXT NOT NULL,
        basis INTEGER NOT NULL
      );
      CREATE TABLE users (id SERIAL PRIMARY KEY, email TEXT UNIQUE);
      CREATE TABLE tickets (
        id SERIAL PRIMARY KEY,
        org_id INTEGER NOT NULL REFERENCES orgs(id),
        status TEXT NOT NULL DEFAULT 'open',
        sla_response_met INTEGER,
        sla_resolve_met INTEGER,
        sla_response_deadline TEXT,
        sla_resolve_deadline TEXT,
        resolved_at TEXT,
        created_at TEXT NOT NULL DEFAULT now()
      );
      CREATE TABLE ticket_replies (
        id SERIAL PRIMARY KEY,
        ticket_id INTEGER NOT NULL REFERENCES tickets(id),
        author_role TEXT NOT NULL DEFAULT 'staff'
      );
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
      CREATE TABLE email_oauth_connections (
        id SERIAL PRIMARY KEY,
        org_id INTEGER NOT NULL UNIQUE REFERENCES orgs(id),
        status TEXT NOT NULL DEFAULT 'connected'
      );
    `)
    for (const statement of statements(migrationSql)) {
      await client.unsafe(statement)
    }
    ;[{ id: orgId }] = await client<{ id: number }[]>`INSERT INTO orgs (name) VALUES ('Acme') RETURNING id`
    ;[{ id: otherOrgId }] = await client<{ id: number }[]>`INSERT INTO orgs (name) VALUES ('Globex') RETURNING id`
  })

  afterAll(async () => {
    if (admin) await admin`DROP SCHEMA IF EXISTS ${admin(schema)} CASCADE`
    await client?.end()
    await admin?.end()
  })

  beforeEach(async () => {
    vi.clearAllMocks()
    await forget()
    await client`TRUNCATE widget_daily_limit_events RESTART IDENTITY`
  })

  it('writes one row per kind, with the limit in force and the counter window', async () => {
    const record = await subject()
    const before = new Date(Date.now() - 1_000)
    await record(orgId, 'near', 250, WINDOW_1)
    await record(orgId, 'reached', 250, WINDOW_1)

    const written = await rows()
    expect(written.map(({ createdAt: _createdAt, ...rest }) => rest)).toEqual([
      { orgId, kind: 'near', dailyLimit: 250, windowResetAt: WINDOW_1.toISOString() },
      { orgId, kind: 'reached', dailyLimit: 250, windowResetAt: WINDOW_1.toISOString() },
    ])
    for (const row of written) expect(row.createdAt.getTime()).toBeGreaterThanOrEqual(before.getTime())
    expect(h.logger.warn).not.toHaveBeenCalled()
  })

  it('adds nothing for a repeat in the same window, from this process or another', async () => {
    const record = await subject()
    await record(orgId, 'reached', 100, WINDOW_1)
    // This process remembers it and skips the write.
    await record(orgId, 'reached', 100, WINDOW_1)
    // Another process has no memory of it; the unique constraint keeps one row.
    await forget()
    await record(orgId, 'reached', 100, WINDOW_1)
    expect((await rows()).map((r) => r.kind)).toEqual(['reached'])
    expect(h.logger.warn).not.toHaveBeenCalled()
  })

  it("adds no new 'reached' when the limit is raised later in the same window", async () => {
    const record = await subject()
    await record(orgId, 'reached', 100, WINDOW_1)
    await forget()
    await record(orgId, 'reached', 200, WINDOW_1)
    expect((await rows()).map((r) => [r.kind, r.dailyLimit])).toEqual([['reached', 100]])
  })

  it('records again in a new window', async () => {
    const record = await subject()
    await record(orgId, 'reached', 100, WINDOW_1)
    await record(orgId, 'reached', 100, WINDOW_2)
    expect((await rows()).map((r) => r.windowResetAt)).toEqual([WINDOW_1.toISOString(), WINDOW_2.toISOString()])
  })

  it("is counted by the daily email's limit line, for its own workspace only", async () => {
    const record = await subject()
    await record(orgId, 'near', 100, WINDOW_1)
    await record(orgId, 'reached', 100, WINDOW_1)
    await record(orgId, 'reached', 100, WINDOW_1)
    await record(otherOrgId, 'reached', 50, WINDOW_1)

    const { computeDigestCounts } = await import('@/lib/digest/lines')
    const db = h.getDb()
    const windowStart = new Date(Date.now() - 60 * 60_000)
    const now = new Date(Date.now() + 60_000)
    expect((await computeDigestCounts(db, orgId, windowStart, now)).limitEvents).toBe(2)
    expect((await computeDigestCounts(db, otherOrgId, windowStart, now)).limitEvents).toBe(1)
  })

  it('logs a write that fails and resolves without throwing', async () => {
    const record = await subject()
    // No such workspace: the foreign key refuses the row.
    await expect(record(999_999, 'reached', 100, WINDOW_1)).resolves.toBeUndefined()
    expect(await rows()).toEqual([])
    expect(h.logger.warn).toHaveBeenCalledWith(
      'widget daily limit event could not be recorded',
      expect.objectContaining({ module: 'widget/usage-limits', orgId: 999_999, kind: 'reached' })
    )
  })

  it('refuses a kind the daily email does not know', async () => {
    await expect(
      client`INSERT INTO widget_daily_limit_events (org_id, kind, daily_limit, window_reset_at) VALUES (${orgId}, 'warning', 100, ${WINDOW_1.toISOString()})`
    ).rejects.toThrow(/check constraint/)
  })
})
