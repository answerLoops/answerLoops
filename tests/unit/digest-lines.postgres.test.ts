import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { and, asc, eq } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import * as dbSchema from '@/lib/db/schema'
import { tickets } from '@/lib/db/schema'
import type { DigestCounts } from '@/lib/digest/lines'

/**
 * The daily email's checklist counts against a real PostgreSQL: each line
 * counts exactly the rows its condition names, only for the workspace asked
 * about, and the "past target" line counts the same tickets the
 * /tickets?pastTarget=1 list shows.
 */

const h = vi.hoisted(() => ({ getDb: vi.fn() }))
vi.mock('@/lib/db/drizzle', () => ({ getDb: h.getDb }))

const migrationSql = fs.readFileSync(path.resolve('drizzle', '0105_daily_digest_runs.sql'), 'utf8')
const statements = (sql: string) => sql.split('--> statement-breakpoint').filter((part) => part.trim())
const url = process.env.TEST_ACTIVITY_DATABASE_URL
const schema = `digest_lines_${randomUUID().replaceAll('-', '')}`

const lines = () => import('@/lib/digest/lines')

describe('daily digest lines', () => {
  it('is selected by the PostgreSQL CI job', () => {
    expect(import.meta.url).toMatch(/\.postgres\.test\.ts$/)
    expect(fs.readFileSync('.github/workflows/ci.yml', 'utf8')).toContain('tests/unit/*.postgres.test.ts')
  })

  it('starts from all zeros', async () => {
    const { EMPTY_DIGEST_COUNTS } = await lines()
    expect(EMPTY_DIGEST_COUNTS).toEqual({
      pastTarget: 0,
      waiting: 0,
      resolved: 0,
      leads: 0,
      canaries: 0,
      limitEvents: 0,
      mailboxDisconnected: 0,
      overBudget: 0,
    })
  })

  it('is empty only when every line is zero', async () => {
    const { EMPTY_DIGEST_COUNTS, isEmptyDigest } = await lines()
    expect(isEmptyDigest(EMPTY_DIGEST_COUNTS)).toBe(true)
    for (const key of Object.keys(EMPTY_DIGEST_COUNTS) as (keyof DigestCounts)[]) {
      expect(isEmptyDigest({ ...EMPTY_DIGEST_COUNTS, [key]: 1 })).toBe(false)
    }
  })
})

describe.skipIf(!url)('daily digest lines on PostgreSQL', () => {
  let admin: postgres.Sql
  let client: postgres.Sql
  let db: ReturnType<typeof drizzle<typeof dbSchema>>

  const now = new Date('2026-12-04T14:00:00.000Z')
  const windowStart = new Date('2026-12-03T14:00:00.000Z')
  const inWindow = '2026-12-04T09:30:00.000Z'
  const beforeWindow = '2026-12-02T09:30:00.000Z'
  const afterNow = '2026-12-04T15:00:00.000Z'
  // SLA deadlines are compared with the database clock, so these sit far
  // from it on either side.
  const pastDeadline = '2020-01-01T00:00:00.000Z'
  const futureDeadline = '2999-01-01T00:00:00.000Z'

  const ids = { org: 0, decoy: 0, quiet: 0 }
  const expectedPastTarget: number[] = []

  async function addOrg(name: string): Promise<number> {
    const [row] = await client<{ id: number }[]>`INSERT INTO orgs (name) VALUES (${name}) RETURNING id`
    return row.id
  }

  async function addTicket(
    orgId: number,
    t: {
      status: string
      createdAt?: string
      resolvedAt?: string | null
      responseMet?: number | null
      resolveMet?: number | null
      responseDeadline?: string | null
      resolveDeadline?: string | null
      replies?: string[]
    }
  ): Promise<number> {
    const [row] = await client<{ id: number }[]>`
      INSERT INTO tickets (org_id, status, created_at, resolved_at, sla_response_met, sla_resolve_met,
        sla_response_deadline, sla_resolve_deadline)
      VALUES (${orgId}, ${t.status}, ${t.createdAt ?? beforeWindow}, ${t.resolvedAt ?? null},
        ${t.responseMet ?? null}, ${t.resolveMet ?? null}, ${t.responseDeadline ?? null}, ${t.resolveDeadline ?? null})
      RETURNING id
    `
    for (const role of t.replies ?? []) {
      await client`INSERT INTO ticket_replies (ticket_id, author_role) VALUES (${row.id}, ${role})`
    }
    return row.id
  }

  /** Every row that should count for a workspace, so the decoy gets the same set. */
  async function seedQualifying(orgId: number): Promise<number[]> {
    await client`UPDATE orgs SET overage_budget_cents = 5000 WHERE id = ${orgId}`
    await client`INSERT INTO billing_alerts (org_id, scope, kind, basis) VALUES (${orgId}, '2026-12', 'budget_100', 5000)`
    const pastTarget = [
      // In progress and past the resolve target.
      await addTicket(orgId, { status: 'in_progress', resolveMet: 0, responseMet: 1 }),
      // Open, past the response target, created long before the window.
      await addTicket(orgId, { status: 'open', responseMet: 0 }),
      // Past the response or resolve deadline with nothing flagging it yet:
      // the flags are only written when a new ticket arrives.
      await addTicket(orgId, { status: 'open', responseDeadline: pastDeadline }),
      await addTicket(orgId, { status: 'in_progress', responseMet: 1, resolveDeadline: pastDeadline }),
    ]
    // Waiting: open, created in the window, no reply from the team or the AI.
    await addTicket(orgId, { status: 'open', createdAt: inWindow, responseMet: 1 })
    await addTicket(orgId, { status: 'open', createdAt: inWindow, replies: ['customer'] })
    // Exactly at the window start counts, and so does Postgres's own text format.
    await addTicket(orgId, { status: 'open', createdAt: windowStart.toISOString() })
    await addTicket(orgId, { status: 'open', createdAt: '2026-12-04 10:15:00.123+00' })
    // Resolved in the window, one of them having missed its response target.
    await addTicket(orgId, { status: 'resolved', resolvedAt: inWindow, responseMet: 0 })
    await addTicket(orgId, { status: 'closed', resolvedAt: '2026-12-04 11:00:00+00' })

    await client`
      INSERT INTO widget_leads (org_id, email, notified_at)
      VALUES (${orgId}, 'one@example.com', NULL), (${orgId}, 'two@example.com', NULL)
    `
    await client`
      INSERT INTO kb_canary_questions (org_id, question, drift_state, drift_reported_at)
      VALUES (${orgId}, 'drifted', 'alerted', NULL)
    `
    await client`
      INSERT INTO widget_daily_limit_events (org_id, kind, daily_limit, created_at, window_reset_at)
      VALUES (${orgId}, 'near', 100, ${inWindow}, ${inWindow}::timestamptz + interval '1 day'), (${orgId}, 'reached', 100, ${windowStart.toISOString()}, ${windowStart.toISOString()}::timestamptz + interval '1 day')
    `
    await client`INSERT INTO email_oauth_connections (org_id, status) VALUES (${orgId}, 'disconnected')`
    return pastTarget
  }

  beforeAll(async () => {
    admin = postgres(url!, { max: 1, onnotice: () => {} })
    await admin`CREATE SCHEMA ${admin(schema)}`
    client = postgres(url!, {
      prepare: false,
      max: 2,
      onnotice: () => {},
      connection: { search_path: `${schema},public,pg_catalog`, statement_timeout: 8_000 },
    })
    db = drizzle(client, { schema: dbSchema })
    h.getDb.mockReturnValue(db)

    // The tables the counts read, cut down to the columns they touch. The
    // limit events table and the canary marker come from the real migration.
    await client.unsafe(`
      CREATE TABLE orgs (id SERIAL PRIMARY KEY, name TEXT NOT NULL, overage_budget_cents INTEGER);
      CREATE TABLE billing_alerts (
        id SERIAL PRIMARY KEY,
        org_id INTEGER NOT NULL REFERENCES orgs(id),
        scope TEXT NOT NULL,
        kind TEXT NOT NULL,
        basis INTEGER NOT NULL,
        sent_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        UNIQUE (org_id, scope, kind, basis)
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

    ids.org = await addOrg('Counted')
    ids.decoy = await addOrg('Decoy')
    ids.quiet = await addOrg('Quiet')

    expectedPastTarget.push(...(await seedQualifying(ids.org)))
    await seedQualifying(ids.decoy)

    // Near misses in the counted workspace.
    // Resolved, so not past target even though it missed the response target.
    await addTicket(ids.org, { status: 'resolved', responseMet: 0, resolvedAt: beforeWindow })
    // Duplicates are never past target.
    await addTicket(ids.org, { status: 'duplicate', responseMet: 0 })
    // Open and on target.
    await addTicket(ids.org, { status: 'open', responseMet: 1, resolveMet: 1 })
    // Past the deadline but no longer outstanding, or a duplicate.
    await addTicket(ids.org, { status: 'resolved', responseDeadline: pastDeadline, resolveDeadline: pastDeadline, resolvedAt: beforeWindow })
    await addTicket(ids.org, { status: 'duplicate', responseDeadline: pastDeadline, resolveDeadline: pastDeadline })
    // Deadlines still ahead.
    await addTicket(ids.org, { status: 'open', responseDeadline: futureDeadline, resolveDeadline: futureDeadline })
    // Past the deadlines, but both targets were met on time.
    await addTicket(ids.org, {
      status: 'open',
      responseMet: 1,
      resolveMet: 1,
      responseDeadline: pastDeadline,
      resolveDeadline: pastDeadline,
    })
    // Answered by the AI, or by the team, so not waiting.
    await addTicket(ids.org, { status: 'open', createdAt: inWindow, replies: ['ai'] })
    await addTicket(ids.org, { status: 'open', createdAt: inWindow, replies: ['customer', 'staff'] })
    // Created in the window but no longer open.
    await addTicket(ids.org, { status: 'in_progress', createdAt: inWindow })
    // Created just before the window.
    await addTicket(ids.org, { status: 'open', createdAt: '2026-12-03T13:59:59.999Z' })
    // Resolved after `now`, exactly at `now`, or before the window.
    await addTicket(ids.org, { status: 'resolved', resolvedAt: afterNow })
    await addTicket(ids.org, { status: 'closed', resolvedAt: now.toISOString() })
    await addTicket(ids.org, { status: 'resolved', resolvedAt: beforeWindow })
    // A resolved time on a ticket that was reopened.
    await addTicket(ids.org, { status: 'open', resolvedAt: inWindow, responseMet: 1 })

    await client`
      INSERT INTO widget_leads (org_id, email, notified_at)
      VALUES (${ids.org}, 'sent@example.com', ${inWindow})
    `
    await client`
      INSERT INTO kb_canary_questions (org_id, question, drift_state, drift_reported_at)
      VALUES (${ids.org}, 'reported', 'alerted', ${inWindow}),
             (${ids.org}, 'fine', 'passing', NULL),
             (${ids.org}, 'new', 'new', NULL)
    `
    await client`
      INSERT INTO widget_daily_limit_events (org_id, kind, daily_limit, created_at, window_reset_at)
      VALUES (${ids.org}, 'near', 100, ${beforeWindow}, ${beforeWindow}::timestamptz + interval '1 day'),
             (${ids.org}, 'reached', 100, ${now.toISOString()}, ${now.toISOString()}::timestamptz + interval '1 day'),
             (${ids.org}, 'reached', 100, ${afterNow}, ${afterNow}::timestamptz + interval '1 day')
    `
    await client`INSERT INTO email_oauth_connections (org_id, status) VALUES (${ids.quiet}, 'connected')`
    // Budget alerts that are not "reached this month at the current budget":
    // last month's, a lower threshold, and one against a budget since raised
    // (the counted workspace's budget is 5000; see seedQualifying).
    await client`
      INSERT INTO billing_alerts (org_id, scope, kind, basis)
      VALUES (${ids.org}, '2026-11', 'budget_100', 5000),
             (${ids.org}, '2026-12', 'budget_90', 5000),
             (${ids.org}, '2026-12', 'budget_100', 2500),
             (${ids.org}, '2026-12', 'cap_90', 3000)
    `
    // A workspace whose budget was cleared: a reached alert no longer counts.
    await client`INSERT INTO billing_alerts (org_id, scope, kind, basis) VALUES (${ids.quiet}, '2026-12', 'budget_100', 5000)`
  })

  afterAll(async () => {
    if (admin) await admin`DROP SCHEMA IF EXISTS ${admin(schema)} CASCADE`
    await client?.end()
    await admin?.end()
  })

  const expected: DigestCounts = {
    pastTarget: 4,
    waiting: 4,
    resolved: 2,
    leads: 2,
    canaries: 1,
    limitEvents: 2,
    mailboxDisconnected: 1,
    overBudget: 1,
  }

  it('counts exactly the qualifying rows of each line', async () => {
    const { computeDigestCounts } = await lines()
    expect(await computeDigestCounts(db, ids.org, windowStart, now)).toEqual(expected)
  })

  it('counts the same inside a transaction', async () => {
    const { computeDigestCounts } = await lines()
    const counts = await db.transaction((tx) => computeDigestCounts(tx, ids.org, windowStart, now))
    expect(counts).toEqual(expected)
  })

  it('never counts another workspace’s rows', async () => {
    const { computeDigestCounts, isEmptyDigest } = await lines()
    // The decoy has only the qualifying set, so its own counts show none of
    // the counted workspace's near misses leaked in either direction.
    expect(await computeDigestCounts(db, ids.decoy, windowStart, now)).toEqual(expected)
    const quiet = await computeDigestCounts(db, ids.quiet, windowStart, now)
    // A connected mailbox is not a line.
    expect(quiet.mailboxDisconnected).toBe(0)
    expect(isEmptyDigest(quiet)).toBe(true)
  })

  it('counts the same tickets the past target list shows', async () => {
    const { ticketCardConditions } = await import('@/lib/db/queries/tickets')
    const rows = await db
      .select({ id: tickets.id })
      .from(tickets)
      .where(and(eq(tickets.orgId, ids.org), ticketCardConditions.pastTarget))
      .orderBy(asc(tickets.id))
    expect(rows.map((r) => r.id)).toEqual(expectedPastTarget)
  })
})
