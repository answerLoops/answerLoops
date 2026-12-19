import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import * as dbSchema from '@/lib/db/schema'
import type { DigestCounts } from '@/lib/digest/lines'
import type { EmailBlock } from '@/lib/email/layout'
import type { SystemEmail } from '@/lib/email/system'

/**
 * The daily email runner against a real PostgreSQL: one run per workspace per
 * local date however many sweeps race, counts frozen when the run is built,
 * a failed send retried for that person only and never more often than the
 * retry gap, nobody emailed after they left or opted out, nothing lost when a
 * day is missed or nobody could receive it, a build that crashes leaves
 * nothing behind, and `retryPending` tells the bot whether to call again.
 */

type CountsHook = (orgId: number) => Promise<void>

const h = vi.hoisted(() => ({
  getDb: vi.fn(),
  send: vi.fn(),
  configured: vi.fn(() => true),
  failNextCount: false,
  afterCount: null as CountsHook | null,
  logs: [] as { level: string; message: string; fields: unknown }[],
}))

vi.mock('@/lib/db/drizzle', () => ({ getDb: h.getDb }))

vi.mock('@/lib/email/system', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/email/system')>()),
  sendSystemEmail: h.send,
  systemEmailConfigured: h.configured,
}))

vi.mock('@/lib/site', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/site')>()),
  appOrigin: () => 'https://app.example.test',
}))

// The real counts, with a way to make one build crash, or to do something
// between the count and the rest of the build.
vi.mock('@/lib/digest/lines', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/digest/lines')>()
  return {
    ...real,
    computeDigestCounts: async (...args: Parameters<typeof real.computeDigestCounts>) => {
      if (h.failNextCount) {
        h.failNextCount = false
        throw new Error('counts failed')
      }
      const counts = await real.computeDigestCounts(...args)
      if (h.afterCount) await h.afterCount(args[1])
      return counts
    },
  }
})

vi.mock('@/lib/logger', () => {
  const at =
    (level: string) =>
    (message: string, fields?: unknown): void => {
      h.logs.push({ level, message, fields })
    }
  return { logger: { debug: at('debug'), info: at('info'), warn: at('warn'), error: at('error') } }
})

const readMigration = (name: string) => fs.readFileSync(path.resolve('drizzle', name), 'utf8')
const statements = (sql: string) => sql.split('--> statement-breakpoint').filter((part) => part.trim())
const url = process.env.TEST_ACTIVITY_DATABASE_URL
const schema = `digest_run_${randomUUID().replaceAll('-', '')}`

const runner = () => import('@/lib/digest/run')

// December in New York is UTC-5, so 9:00 there is 14:00Z. The send time is 8:45.
const MIN = 60 * 1000
const at = (iso: string) => new Date(iso)
const DEC_07_9AM = at('2026-12-07T14:05:00.000Z')
const DEC_08_9AM = at('2026-12-08T14:05:00.000Z')
/** No pause between sends, so the tests run fast. Spacing has its own test. */
const FAST = { sendIntervalMs: 0 }

describe('daily digest runner', () => {
  it('is selected by the PostgreSQL CI job', () => {
    expect(import.meta.url).toMatch(/\.postgres\.test\.ts$/)
    expect(fs.readFileSync('.github/workflows/ci.yml', 'utf8')).toContain('tests/unit/*.postgres.test.ts')
  })

  it('exports the limits the sweep works to', async () => {
    const {
      MAX_DIGEST_ATTEMPTS,
      DIGEST_RETRY_GAP_MS,
      DIGEST_SWEEP_BUDGET_MS,
      DIGEST_SEND_INTERVAL_MS,
      DIGEST_COMMIT_LAG_MS,
    } = await runner()
    expect(DIGEST_SWEEP_BUDGET_MS).toBe(90_000)
    expect(DIGEST_SEND_INTERVAL_MS).toBe(600)
    expect(DIGEST_COMMIT_LAG_MS).toBe(2 * 60 * 1000)
    expect(MAX_DIGEST_ATTEMPTS).toBe(5)
    expect(DIGEST_RETRY_GAP_MS).toBe(5 * 60 * 1000)
  })
})

describe.skipIf(!url)('daily digest runner on PostgreSQL', () => {
  let admin: postgres.Sql
  let client: postgres.Sql
  /** A separate connection, for writes that commit while a build is open. */
  let side: postgres.Sql

  const connect = (max: number) =>
    postgres(url!, {
      prepare: false,
      max,
      onnotice: () => {},
      connection: { search_path: `${schema},public,pg_catalog`, statement_timeout: 8_000 },
    })

  async function addOrg(
    name: string,
    opts: { days?: string; since?: string; deleted?: boolean } = {}
  ): Promise<number> {
    const [row] = await client<{ id: number }[]>`
      INSERT INTO orgs (name, digest_days, digest_since, deleted_at)
      VALUES (${name}, ${opts.days ?? 'every_day'},
        ${opts.since ?? '2026-12-01T00:00:00.000Z'}, ${opts.deleted ? '2026-12-02T00:00:00.000Z' : null})
      RETURNING id
    `
    return row.id
  }

  async function addMember(
    orgId: number,
    email: string,
    role = 'owner',
    flags: { approved?: boolean; optedOut?: boolean } = {}
  ): Promise<number> {
    const [user] = await client<{ id: number }[]>`INSERT INTO users (email) VALUES (${email}) RETURNING id`
    await client`
      INSERT INTO memberships (user_id, org_id, role, digest_approved, digest_opted_out)
      VALUES (${user.id}, ${orgId}, ${role}, ${flags.approved ?? false}, ${flags.optedOut ?? false})
    `
    return user.id
  }

  async function addLead(orgId: number, email: string, sql: postgres.Sql = client): Promise<number> {
    const [row] = await sql<{ id: number }[]>`
      INSERT INTO widget_leads (org_id, email) VALUES (${orgId}, ${email}) RETURNING id
    `
    return row.id
  }

  async function addCanary(orgId: number, driftState: string): Promise<number> {
    const [row] = await client<{ id: number }[]>`
      INSERT INTO kb_canary_questions (org_id, question, drift_state)
      VALUES (${orgId}, 'question', ${driftState}) RETURNING id
    `
    return row.id
  }

  async function addResolvedTicket(orgId: number, resolvedAt: string): Promise<void> {
    await client`
      INSERT INTO tickets (org_id, status, created_at, resolved_at)
      VALUES (${orgId}, 'resolved', '2026-11-01T00:00:00.000Z', ${resolvedAt})
    `
  }

  interface RunRow {
    id: number
    local_date: string
    status: string
    counts: DigestCounts | null
    window_start: Date | null
    window_end: Date | null
    built_at: Date | null
  }

  // Drizzle shares this client and has it return timestamps as text, so the
  // raw queries here turn them back into Dates.
  const toDate = (value: unknown): Date | null => (value == null ? null : new Date(value as string))

  const runsOf = async (orgId: number): Promise<RunRow[]> => {
    const rows = await client<RunRow[]>`
      SELECT id, local_date, status, counts, window_start, window_end, built_at
      FROM digest_runs WHERE org_id = ${orgId} ORDER BY local_date
    `
    return rows.map((r) => ({
      ...r,
      window_start: toDate(r.window_start),
      window_end: toDate(r.window_end),
      built_at: toDate(r.built_at),
    }))
  }

  interface DeliveryRow {
    run_id: number
    user_id: number
    status: string
    attempts: number
    sent_at: Date | null
  }

  const deliveriesOf = (runId: number) => client<DeliveryRow[]>`
    SELECT run_id, user_id, status, attempts, sent_at
    FROM digest_deliveries WHERE run_id = ${runId} ORDER BY user_id
  `

  const deliveryOf = async (runId: number, userId: number): Promise<DeliveryRow> => {
    const [row] = await client<DeliveryRow[]>`
      SELECT run_id, user_id, status, attempts, sent_at
      FROM digest_deliveries WHERE run_id = ${runId} AND user_id = ${userId}
    `
    return { ...row, sent_at: toDate(row.sent_at) }
  }

  const leadNotifiedAt = async (id: number): Promise<Date | null> => {
    const [row] = await client<{ notified_at: Date | null }[]>`SELECT notified_at FROM widget_leads WHERE id = ${id}`
    return toDate(row.notified_at)
  }

  const canaryReportedAt = async (id: number): Promise<Date | null> => {
    const [row] = await client<{ drift_reported_at: Date | null }[]>`
      SELECT drift_reported_at FROM kb_canary_questions WHERE id = ${id}
    `
    return toDate(row.drift_reported_at)
  }

  const sentEmails = () => h.send.mock.calls.map(([email]) => email as SystemEmail)
  const sentTo = () => sentEmails().map((e) => e.to)

  async function textOf(email: SystemEmail): Promise<string> {
    const { renderEmail } = await import('@/lib/email/layout')
    return renderEmail(email.blocks as EmailBlock[]).text
  }

  /** Fails the next `times` sends to `address`; every other send succeeds. */
  function failSendsTo(address: string, times = 1): void {
    let left = times
    h.send.mockImplementation(async (email: SystemEmail) => {
      if (email.to === address && left > 0) {
        left -= 1
        return false
      }
      return true
    })
  }

  beforeAll(async () => {
    admin = postgres(url!, { max: 1, onnotice: () => {} })
    await admin`CREATE SCHEMA ${admin(schema)}`
    client = connect(4)
    side = connect(1)
    h.getDb.mockReturnValue(drizzle(client, { schema: dbSchema }))

    // The tables the runner and the counts read, cut down to the columns they
    // touch. The digest columns and tables come from the real migrations.
    await client.unsafe(`
      CREATE TABLE orgs (id SERIAL PRIMARY KEY, name TEXT NOT NULL, deleted_at TIMESTAMPTZ, overage_budget_cents INTEGER);
      CREATE TABLE billing_alerts (
        id SERIAL PRIMARY KEY,
        org_id INTEGER NOT NULL REFERENCES orgs(id),
        scope TEXT NOT NULL,
        kind TEXT NOT NULL,
        basis INTEGER NOT NULL
      );
      CREATE TABLE users (id SERIAL PRIMARY KEY, email TEXT UNIQUE);
      CREATE TABLE memberships (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id),
        org_id INTEGER NOT NULL REFERENCES orgs(id),
        role TEXT NOT NULL DEFAULT 'owner',
        created_at TEXT NOT NULL DEFAULT now(),
        UNIQUE (user_id, org_id)
      );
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
        notified_at TIMESTAMPTZ,
        created_at TEXT NOT NULL DEFAULT now()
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
    for (const name of ['0104_daily_digest_settings.sql', '0105_daily_digest_runs.sql']) {
      for (const statement of statements(readMigration(name))) {
        await client.unsafe(statement)
      }
    }
  })

  beforeEach(async () => {
    await client.unsafe(`
      TRUNCATE digest_deliveries, digest_runs, widget_daily_limit_events, kb_canary_questions,
        widget_leads, ticket_replies, tickets, email_oauth_connections, memberships, users, orgs
      RESTART IDENTITY CASCADE
    `)
    h.send.mockReset()
    h.send.mockResolvedValue(true)
    h.configured.mockReset()
    h.configured.mockReturnValue(true)
    h.failNextCount = false
    h.afterCount = null
    h.logs.length = 0
  })

  afterAll(async () => {
    if (admin) await admin`DROP SCHEMA IF EXISTS ${admin(schema)} CASCADE`
    await side?.end()
    await client?.end()
    await admin?.end()
  })

  it('builds one run and sends each recipient once when two sweeps race', async () => {
    const { runDailyDigests } = await runner()
    const org = await addOrg('Acme')
    await addMember(org, 'a@example.com', 'owner')
    await addMember(org, 'b@example.com', 'admin')
    await addLead(org, 'lead@example.com')

    const results = await Promise.all([runDailyDigests(DEC_07_9AM, FAST), runDailyDigests(DEC_07_9AM, FAST)])

    const runs = await runsOf(org)
    expect(runs).toHaveLength(1)
    expect(runs[0]).toMatchObject({ local_date: '2026-12-07', status: 'built' })
    expect(sentTo().sort()).toEqual(['a@example.com', 'b@example.com'])
    expect(results.reduce((n, r) => n + r.claimed, 0)).toBe(1)
    expect(results.reduce((n, r) => n + r.sent, 0)).toBe(2)
    // Everything went out, so the next sweep finds nothing to do and does
    // not ask the bot to come back.
    h.send.mockClear()
    expect(await runDailyDigests(new Date(DEC_07_9AM.getTime() + MIN), FAST)).toEqual({
      claimed: 0,
      built: 0,
      sent: 0,
      failed: 0,
      skipped: 0,
      retryPending: false,
    })
    expect(h.send).not.toHaveBeenCalled()
    expect((await deliveriesOf(runs[0].id)).map((d) => d.status)).toEqual(['sent', 'sent'])
    // A lost race is not an error.
    expect(h.logs.filter((l) => l.level === 'error')).toEqual([])
  })

  it('does not ask the bot back once every delivery is sent', async () => {
    const { runDailyDigests } = await runner()
    const org = await addOrg('Acme')
    await addMember(org, 'a@example.com', 'owner')
    await addMember(org, 'b@example.com', 'admin')
    await addLead(org, 'lead@example.com')

    expect(await runDailyDigests(DEC_07_9AM, FAST)).toEqual({
      claimed: 1,
      built: 1,
      sent: 2,
      failed: 0,
      skipped: 0,
      retryPending: false,
    })
  })

  it('asks the bot back when a build lost to another sweep that has not built it either', async () => {
    const { runDailyDigests } = await runner()
    const org = await addOrg('Acme')
    await addMember(org, 'owner@example.com', 'owner')
    const lead = await addLead(org, 'lead@example.com')

    // Between the count and the marking, another connection changes the lead
    // the build is about to mark. The build is refused and rolls back whole,
    // so nobody has built today's run yet.
    h.afterCount = async () => {
      h.afterCount = null
      await side`UPDATE widget_leads SET email = 'changed@example.com' WHERE id = ${lead}`
    }
    const lost = await runDailyDigests(DEC_07_9AM, FAST)
    expect(lost).toMatchObject({ claimed: 0, built: 0, sent: 0, retryPending: true })
    expect(await runsOf(org)).toEqual([])

    // The retry builds and sends it.
    const retry = await runDailyDigests(new Date(DEC_07_9AM.getTime() + 5 * MIN), FAST)
    expect(retry).toMatchObject({ claimed: 1, built: 1, sent: 1, retryPending: false })
  })

  it('retries a failed send for that person only, and not before the retry gap', async () => {
    const { runDailyDigests } = await runner()
    const org = await addOrg('Acme')
    const a = await addMember(org, 'a@example.com', 'owner')
    const b = await addMember(org, 'b@example.com', 'admin')
    await addLead(org, 'lead@example.com')
    failSendsTo('a@example.com', 2)

    const first = await runDailyDigests(DEC_07_9AM, FAST)
    expect(first).toEqual({ claimed: 1, built: 1, sent: 1, failed: 1, skipped: 0, retryPending: true })
    const [run] = await runsOf(org)
    expect(await deliveryOf(run.id, a)).toMatchObject({ status: 'failed', attempts: 1, sent_at: null })
    expect(await deliveryOf(run.id, b)).toMatchObject({ status: 'sent', attempts: 1 })

    // Six minutes later: only A, and it fails again.
    h.send.mockClear()
    const second = await runDailyDigests(new Date(DEC_07_9AM.getTime() + 6 * MIN), FAST)
    expect(sentTo()).toEqual(['a@example.com'])
    expect(second).toEqual({ claimed: 0, built: 0, sent: 0, failed: 1, skipped: 0, retryPending: true })

    // One minute after that is inside the retry gap: nobody, but A is still
    // owed a try, so the bot is asked to come back.
    h.send.mockClear()
    const insideGap = await runDailyDigests(new Date(DEC_07_9AM.getTime() + 7 * MIN), FAST)
    expect(h.send).not.toHaveBeenCalled()
    expect(insideGap.retryPending).toBe(true)
    expect(await deliveryOf(run.id, a)).toMatchObject({ status: 'failed', attempts: 2 })

    // Past the gap, A gets it and B is never sent a second copy.
    const later = await runDailyDigests(new Date(DEC_07_9AM.getTime() + 12 * MIN), FAST)
    expect(sentTo()).toEqual(['a@example.com'])
    expect(later.sent).toBe(1)
    expect(later.retryPending).toBe(false)
    expect(await deliveryOf(run.id, a)).toMatchObject({ status: 'sent', attempts: 3 })
    expect(await deliveryOf(run.id, b)).toMatchObject({ status: 'sent', attempts: 1 })

    // Logs never carry an address.
    expect(JSON.stringify(h.logs)).not.toContain('@example.com')
  })

  it('stops retrying after the maximum number of attempts', async () => {
    const { runDailyDigests, MAX_DIGEST_ATTEMPTS } = await runner()
    const org = await addOrg('Acme')
    const a = await addMember(org, 'a@example.com', 'owner')
    await addLead(org, 'lead@example.com')
    h.send.mockResolvedValue(false)

    const results = []
    for (let i = 0; i < MAX_DIGEST_ATTEMPTS + 2; i++) {
      results.push(await runDailyDigests(new Date(DEC_07_9AM.getTime() + i * 6 * MIN), FAST))
    }
    expect(h.send).toHaveBeenCalledTimes(MAX_DIGEST_ATTEMPTS)
    // The bot is asked back while tries are left, and not once they are used up.
    expect(results.map((r) => r.retryPending)).toEqual([
      ...Array.from({ length: MAX_DIGEST_ATTEMPTS - 1 }, () => true),
      false,
      false,
      false,
    ])
    const [run] = await runsOf(org)
    expect(await deliveryOf(run.id, a)).toMatchObject({ status: 'failed', attempts: MAX_DIGEST_ATTEMPTS })
  })

  it('resends the counts frozen at build, and counts later items in the next run', async () => {
    const { runDailyDigests } = await runner()
    const org = await addOrg('Acme')
    const a = await addMember(org, 'a@example.com', 'owner')
    await addMember(org, 'b@example.com', 'admin')
    await addLead(org, 'one@example.com')
    await addLead(org, 'two@example.com')
    failSendsTo('a@example.com')

    await runDailyDigests(DEC_07_9AM, FAST)
    const late = await addLead(org, 'three@example.com')

    h.send.mockClear()
    await runDailyDigests(new Date(DEC_07_9AM.getTime() + 6 * MIN), FAST)
    const [retry] = sentEmails()
    expect(retry.to).toBe('a@example.com')
    expect(await textOf(retry)).toContain('2 new leads from AI Chat')
    expect(retry.subject).toContain('2 new leads from AI Chat')
    const [run] = await runsOf(org)
    expect(await deliveryOf(run.id, a)).toMatchObject({ status: 'sent' })
    expect(await leadNotifiedAt(late)).toBeNull()

    // The next local day picks up the lead that came in after the build.
    h.send.mockClear()
    await runDailyDigests(DEC_08_9AM, FAST)
    const runs = await runsOf(org)
    expect(runs.map((r) => r.local_date)).toEqual(['2026-12-07', '2026-12-08'])
    expect(runs[1].counts?.leads).toBe(1)
    expect(sentEmails()).toHaveLength(2)
    for (const email of sentEmails()) expect(await textOf(email)).toContain('1 new lead from AI Chat')
    expect(await leadNotifiedAt(late)).toEqual(DEC_08_9AM)
  })

  it('skips a delivery whose recipient left', async () => {
    const { runDailyDigests } = await runner()
    const org = await addOrg('Acme')
    const a = await addMember(org, 'a@example.com', 'owner')
    await addMember(org, 'b@example.com', 'admin')
    await addLead(org, 'lead@example.com')
    failSendsTo('a@example.com')

    await runDailyDigests(DEC_07_9AM, FAST)
    await client`DELETE FROM memberships WHERE org_id = ${org} AND user_id = ${a}`

    h.send.mockClear()
    const result = await runDailyDigests(new Date(DEC_07_9AM.getTime() + 6 * MIN), FAST)
    expect(h.send).not.toHaveBeenCalled()
    expect(result.skipped).toBe(1)
    const [run] = await runsOf(org)
    expect(await deliveryOf(run.id, a)).toMatchObject({ status: 'skipped' })

    // Skipped is final.
    await runDailyDigests(new Date(DEC_07_9AM.getTime() + 20 * MIN), FAST)
    expect(h.send).not.toHaveBeenCalled()
  })

  it('skips a delivery whose recipient opted out after the build', async () => {
    const { runDailyDigests } = await runner()
    const org = await addOrg('Acme')
    const a = await addMember(org, 'a@example.com', 'owner')
    await addLead(org, 'lead@example.com')
    failSendsTo('a@example.com')

    await runDailyDigests(DEC_07_9AM, FAST)
    await client`UPDATE memberships SET digest_opted_out = TRUE WHERE org_id = ${org} AND user_id = ${a}`

    h.send.mockClear()
    await runDailyDigests(new Date(DEC_07_9AM.getTime() + 6 * MIN), FAST)
    expect(h.send).not.toHaveBeenCalled()
    const [run] = await runsOf(org)
    expect(await deliveryOf(run.id, a)).toMatchObject({ status: 'skipped' })
  })

  it('uses the recipient’s current role for the footer', async () => {
    const { runDailyDigests } = await runner()
    const org = await addOrg('Acme')
    await addMember(org, 'owner@example.com', 'owner')
    await addMember(org, 'member@example.com', 'member', { approved: true })
    await addLead(org, 'lead@example.com')

    await runDailyDigests(DEC_07_9AM, FAST)
    const byAddress = Object.fromEntries(await Promise.all(sentEmails().map(async (e) => [e.to, await textOf(e)])))
    expect(byAddress['owner@example.com']).toContain("you're an owner or admin of Acme")
    expect(byAddress['member@example.com']).toContain('an admin added you to the daily email for Acme')
  })

  it('records no_recipients without moving any marker, and counts the same items once someone opts back in', async () => {
    const { runDailyDigests } = await runner()
    const org = await addOrg('Acme')
    const owner = await addMember(org, 'owner@example.com', 'owner', { optedOut: true })
    const lead = await addLead(org, 'lead@example.com')
    const canary = await addCanary(org, 'alerted')

    const result = await runDailyDigests(DEC_07_9AM, FAST)
    expect(result).toEqual({ claimed: 1, built: 0, sent: 0, failed: 0, skipped: 0, retryPending: false })
    const [run] = await runsOf(org)
    expect(run).toMatchObject({ status: 'no_recipients', counts: null, built_at: null })
    expect(await deliveriesOf(run.id)).toEqual([])
    expect(await leadNotifiedAt(lead)).toBeNull()
    expect(await canaryReportedAt(canary)).toBeNull()
    expect(h.send).not.toHaveBeenCalled()

    await client`UPDATE memberships SET digest_opted_out = FALSE WHERE user_id = ${owner}`
    await runDailyDigests(DEC_08_9AM, FAST)
    const runs = await runsOf(org)
    expect(runs[1]).toMatchObject({ local_date: '2026-12-08', status: 'built' })
    expect(runs[1].counts).toMatchObject({ leads: 1, canaries: 1 })
    expect(sentTo()).toEqual(['owner@example.com'])
    expect(await leadNotifiedAt(lead)).toEqual(DEC_08_9AM)
    expect(await canaryReportedAt(canary)).toEqual(DEC_08_9AM)
  })

  it('records skipped_empty with no deliveries and no email when there is nothing to report', async () => {
    const { runDailyDigests } = await runner()
    const org = await addOrg('Acme', { since: '2026-12-01T00:00:00.000Z' })
    await addMember(org, 'owner@example.com', 'owner')

    const result = await runDailyDigests(DEC_07_9AM, FAST)
    expect(result).toEqual({ claimed: 1, built: 0, sent: 0, failed: 0, skipped: 0, retryPending: false })
    const [run] = await runsOf(org)
    expect(run).toMatchObject({ status: 'skipped_empty', counts: null, built_at: null })
    expect(run.window_start).toEqual(at('2026-12-01T00:00:00.000Z'))
    expect(await deliveriesOf(run.id)).toEqual([])
    expect(h.send).not.toHaveBeenCalled()

    // Recorded once: a later sweep that day does nothing.
    await runDailyDigests(new Date(DEC_07_9AM.getTime() + 30 * MIN), FAST)
    expect(await runsOf(org)).toHaveLength(1)
  })

  it('covers a missed day from the last run that reached someone', async () => {
    const { runDailyDigests } = await runner()
    const org = await addOrg('Acme')
    await addMember(org, 'owner@example.com', 'owner')
    await addResolvedTicket(org, '2026-12-06T12:00:00.000Z')

    const dec06 = at('2026-12-06T14:05:00.000Z')
    await runDailyDigests(dec06, FAST)
    // No sweep at all on 12-07; a ticket is resolved that day.
    await addResolvedTicket(org, '2026-12-07T10:00:00.000Z')
    await runDailyDigests(DEC_08_9AM, FAST)

    const runs = await runsOf(org)
    expect(runs.map((r) => [r.local_date, r.status])).toEqual([
      ['2026-12-06', 'built'],
      ['2026-12-08', 'built'],
    ])
    expect(runs[0].counts?.resolved).toBe(1)
    // The window starts where 12-06's stopped: two minutes before its build.
    expect(runs[1].window_start).toEqual(new Date(dec06.getTime() - 2 * MIN))
    expect(runs[1].counts?.resolved).toBe(1)
  })

  it('starts the window at the last run that reached someone, not the last run built', async () => {
    const { runDailyDigests } = await runner()
    const org = await addOrg('Acme', { since: '2026-12-01T00:00:00.000Z' })
    await addMember(org, 'owner@example.com', 'owner')
    await addResolvedTicket(org, '2026-12-07T10:00:00.000Z')
    h.send.mockResolvedValue(false)

    await runDailyDigests(DEC_07_9AM, FAST)
    h.send.mockResolvedValue(true)
    await runDailyDigests(DEC_08_9AM, FAST)

    const runs = await runsOf(org)
    // Nobody got 12-07's email, so 12-08's covers the same period again.
    expect(runs[1].window_start).toEqual(at('2026-12-01T00:00:00.000Z'))
    expect(runs[1].counts?.resolved).toBe(1)
  })

  it('does not count a canary that went back to passing before the build', async () => {
    const { runDailyDigests } = await runner()
    const org = await addOrg('Acme')
    await addMember(org, 'owner@example.com', 'owner')
    await addLead(org, 'lead@example.com')
    // Alerted, then passing again before the email was built: the canary job
    // sets it back to passing and clears the marker.
    const recovered = await addCanary(org, 'passing')
    const drifting = await addCanary(org, 'alerted')

    await runDailyDigests(DEC_07_9AM, FAST)
    const [run] = await runsOf(org)
    expect(run.counts?.canaries).toBe(1)
    expect(await canaryReportedAt(recovered)).toBeNull()
    expect(await canaryReportedAt(drifting)).toEqual(DEC_07_9AM)
    expect(await textOf(sentEmails()[0])).toContain('1 canary question stopped passing')
  })

  it('builds the next day at 8:45 after a run built the afternoon before, chaining the windows', async () => {
    const { runDailyDigests } = await runner()
    const org = await addOrg('Acme')
    await addMember(org, 'owner@example.com', 'owner')
    await addLead(org, 'first@example.com')

    // Day N's run is built at 15:00 in New York (a first deploy in the
    // afternoon, say), under 18 hours before day N+1's 8:45.
    const dayNAfternoon = at('2026-12-06T20:00:00.000Z')
    await runDailyDigests(dayNAfternoon, FAST)
    await addLead(org, 'second@example.com')

    // Day N+1 at 8:45 is built and sent.
    const dayN1 = at('2026-12-07T13:45:00.000Z')
    expect(await runDailyDigests(dayN1, FAST)).toMatchObject({ claimed: 1, built: 1, sent: 1, retryPending: false })
    const runs = await runsOf(org)
    expect(runs.map((r) => [r.local_date, r.status])).toEqual([
      ['2026-12-06', 'built'],
      ['2026-12-07', 'built'],
    ])
    expect(runs[1].counts?.leads).toBe(1)
    expect(sentTo()).toEqual(['owner@example.com', 'owner@example.com'])

    // No gap and no overlap between the two windows.
    expect(runs[0].window_end).toEqual(new Date(dayNAfternoon.getTime() - 2 * MIN))
    expect(runs[1].window_start).toEqual(runs[0].window_end)
    expect(runs[1].window_end).toEqual(new Date(dayN1.getTime() - 2 * MIN))
  })

  it('never builds the same New York date twice', async () => {
    const { runDailyDigests } = await runner()
    const org = await addOrg('Acme')
    await addMember(org, 'owner@example.com', 'owner')
    await addLead(org, 'lead@example.com')

    await runDailyDigests(DEC_07_9AM, FAST)
    await addLead(org, 'later@example.com')
    h.send.mockClear()

    // Later the same New York day, up to 23:59, nothing new is built or sent.
    for (const iso of ['2026-12-07T19:00:00.000Z', '2026-12-08T04:59:00.000Z']) {
      expect(await runDailyDigests(at(iso), FAST)).toMatchObject({ claimed: 0, built: 0, sent: 0, retryPending: false })
    }
    expect((await runsOf(org)).map((r) => r.local_date)).toEqual(['2026-12-07'])
    expect(h.send).not.toHaveBeenCalled()
  })

  it('leaves no run behind when a build crashes, so the next sweep builds it', async () => {
    const { runDailyDigests } = await runner()
    const org = await addOrg('Acme')
    await addMember(org, 'owner@example.com', 'owner')
    const lead = await addLead(org, 'lead@example.com')
    h.failNextCount = true

    const crashed = await runDailyDigests(DEC_07_9AM, FAST)
    // The build rolled back, so the bot is asked to come back for it.
    expect(crashed).toEqual({ claimed: 0, built: 0, sent: 0, failed: 0, skipped: 0, retryPending: true })
    expect(await runsOf(org)).toEqual([])
    expect(await leadNotifiedAt(lead)).toBeNull()
    expect(h.send).not.toHaveBeenCalled()
    expect(h.logs.some((l) => l.level === 'error')).toBe(true)

    const next = new Date(DEC_07_9AM.getTime() + 10 * MIN)
    await runDailyDigests(next, FAST)
    const runs = await runsOf(org)
    expect(runs).toHaveLength(1)
    expect(runs[0].status).toBe('built')
    expect(sentTo()).toEqual(['owner@example.com'])
    expect(await leadNotifiedAt(lead)).toEqual(next)
  })

  it('keeps one workspace’s crash from stopping the others', async () => {
    const { runDailyDigests } = await runner()
    const first = await addOrg('First')
    await addMember(first, 'first@example.com', 'owner')
    await addLead(first, 'lead@example.com')
    const second = await addOrg('Second')
    await addMember(second, 'second@example.com', 'owner')
    await addLead(second, 'lead@example.com')
    h.failNextCount = true

    await runDailyDigests(DEC_07_9AM, FAST)
    expect(await runsOf(first)).toEqual([])
    expect(await runsOf(second)).toHaveLength(1)
    expect(sentTo()).toEqual(['second@example.com'])
  })

  it('builds nothing while no email service is configured, so no item is lost', async () => {
    const { runDailyDigests } = await runner()
    const org = await addOrg('Acme')
    await addMember(org, 'owner@example.com', 'owner')
    const lead = await addLead(org, 'lead@example.com')
    const canary = await addCanary(org, 'alerted')
    h.configured.mockReturnValue(false)

    expect(await runDailyDigests(DEC_07_9AM, FAST)).toEqual({
      claimed: 0,
      built: 0,
      sent: 0,
      failed: 0,
      skipped: 0,
      retryPending: false,
    })
    expect(await runsOf(org)).toEqual([])
    expect(await leadNotifiedAt(lead)).toBeNull()
    expect(await canaryReportedAt(canary)).toBeNull()
    expect(h.send).not.toHaveBeenCalled()
    expect(h.logs.filter((l) => l.level === 'info')).toHaveLength(1)
    expect(JSON.stringify(h.logs)).not.toContain('@example.com')

    // Once email works again, the same items are in the email.
    h.configured.mockReturnValue(true)
    const later = new Date(DEC_07_9AM.getTime() + 10 * MIN)
    await runDailyDigests(later, FAST)
    const [run] = await runsOf(org)
    expect(run).toMatchObject({ status: 'built', counts: expect.objectContaining({ leads: 1, canaries: 1 }) })
    expect(sentTo()).toEqual(['owner@example.com'])
    expect(await leadNotifiedAt(lead)).toEqual(later)
  })

  it('gives a deleted workspace no run', async () => {
    const { runDailyDigests } = await runner()
    const org = await addOrg('Gone', { deleted: true })
    await addMember(org, 'owner@example.com', 'owner')
    await addLead(org, 'lead@example.com')

    await runDailyDigests(DEC_07_9AM, FAST)
    expect(await runsOf(org)).toEqual([])
    expect(h.send).not.toHaveBeenCalled()
  })

  it('does nothing before 8:45 in New York, and builds at 8:45', async () => {
    const { runDailyDigests } = await runner()
    const org = await addOrg('Acme')
    await addMember(org, 'owner@example.com', 'owner')
    await addLead(org, 'lead@example.com')

    // 8:44:59 in New York.
    expect(await runDailyDigests(at('2026-12-07T13:44:59.000Z'), FAST)).toEqual({
      claimed: 0,
      built: 0,
      sent: 0,
      failed: 0,
      skipped: 0,
      retryPending: false,
    })
    expect(await runsOf(org)).toEqual([])

    // 8:45:00 in New York.
    await runDailyDigests(at('2026-12-07T13:45:00.000Z'), FAST)
    expect((await runsOf(org)).map((r) => r.local_date)).toEqual(['2026-12-07'])
    expect(sentTo()).toEqual(['owner@example.com'])
  })

  it('lets a failed delivery from yesterday expire, and lists its lead again today', async () => {
    const { runDailyDigests } = await runner()
    const org = await addOrg('Acme')
    const owner = await addMember(org, 'owner@example.com', 'owner')
    const lead = await addLead(org, 'lead@example.com')
    h.send.mockResolvedValue(false)

    await runDailyDigests(DEC_07_9AM, FAST)
    const [yesterday] = await runsOf(org)
    expect(await deliveryOf(yesterday.id, owner)).toMatchObject({ status: 'failed', attempts: 1 })
    // Just before today's send time, yesterday's failed delivery has tries
    // left but can no longer be sent, so the bot is not asked back for it.
    expect((await runDailyDigests(at('2026-12-08T13:40:00.000Z'), FAST)).retryPending).toBe(false)

    h.send.mockClear()
    h.send.mockResolvedValue(true)
    await runDailyDigests(DEC_08_9AM, FAST)
    // Yesterday's delivery is not retried, and today's build closed it...
    expect(await deliveryOf(yesterday.id, owner)).toMatchObject({ status: 'skipped', attempts: 1 })
    // ...but nobody got it, so its lead is in today's email instead.
    const runs = await runsOf(org)
    expect(runs[1]).toMatchObject({ local_date: '2026-12-08', status: 'built' })
    expect(runs[1].counts?.leads).toBe(1)
    expect(sentTo()).toEqual(['owner@example.com'])
    expect(await textOf(sentEmails()[0])).toContain('1 new lead from AI Chat')
    expect(await leadNotifiedAt(lead)).toEqual(DEC_08_9AM)
    expect(await deliveryOf(runs[1].id, owner)).toMatchObject({ status: 'sent' })
  })

  it('hands back the leads and canary of a run whose every send failed all day', async () => {
    const { runDailyDigests } = await runner()
    const org = await addOrg('Acme')
    await addMember(org, 'a@example.com', 'owner')
    await addMember(org, 'b@example.com', 'admin')
    const leads = [await addLead(org, 'one@example.com'), await addLead(org, 'two@example.com')]
    const canary = await addCanary(org, 'alerted')
    h.send.mockResolvedValue(false)

    // Every retry that day fails too.
    for (let i = 0; i < 7; i++) await runDailyDigests(new Date(DEC_07_9AM.getTime() + i * 6 * MIN), FAST)
    const [failed] = await runsOf(org)
    expect((await deliveriesOf(failed.id)).map((d) => d.status)).toEqual(['failed', 'failed'])
    expect(await leadNotifiedAt(leads[0])).toEqual(DEC_07_9AM)

    h.send.mockClear()
    h.send.mockResolvedValue(true)
    await runDailyDigests(DEC_08_9AM, FAST)
    const runs = await runsOf(org)
    expect(runs[1].counts).toMatchObject({ leads: 2, canaries: 1 })
    expect(sentTo().sort()).toEqual(['a@example.com', 'b@example.com'])
    for (const id of leads) expect(await leadNotifiedAt(id)).toEqual(DEC_08_9AM)
    expect(await canaryReportedAt(canary)).toEqual(DEC_08_9AM)
    const [marks] = await client<{ leads: number; canaries: number }[]>`
      SELECT
        (SELECT count(*)::int FROM widget_leads WHERE digest_run_id = ${runs[1].id}) AS leads,
        (SELECT count(*)::int FROM kb_canary_questions WHERE drift_reported_run_id = ${runs[1].id}) AS canaries
    `
    expect(marks).toEqual({ leads: 2, canaries: 1 })
  })

  it('hands back the leads and canary when the only recipient left after the build', async () => {
    const { runDailyDigests } = await runner()
    const org = await addOrg('Acme')
    const leaver = await addMember(org, 'leaver@example.com', 'owner')
    const lead = await addLead(org, 'lead@example.com')
    const canary = await addCanary(org, 'alerted')
    failSendsTo('leaver@example.com')

    await runDailyDigests(DEC_07_9AM, FAST)
    await client`DELETE FROM memberships WHERE user_id = ${leaver}`
    await runDailyDigests(new Date(DEC_07_9AM.getTime() + 6 * MIN), FAST)
    const [first] = await runsOf(org)
    expect(await deliveryOf(first.id, leaver)).toMatchObject({ status: 'skipped' })

    // Someone new joins; the next day's email lists the same items.
    await addMember(org, 'new@example.com', 'owner')
    h.send.mockClear()
    await runDailyDigests(DEC_08_9AM, FAST)
    const runs = await runsOf(org)
    expect(runs[1].counts).toMatchObject({ leads: 1, canaries: 1 })
    expect(sentTo()).toEqual(['new@example.com'])
    expect(await leadNotifiedAt(lead)).toEqual(DEC_08_9AM)
    expect(await canaryReportedAt(canary)).toEqual(DEC_08_9AM)
  })

  it('keeps the markers when one of two recipients got the email, and counts nothing twice', async () => {
    const { runDailyDigests } = await runner()
    const org = await addOrg('Acme')
    await addMember(org, 'a@example.com', 'owner')
    await addMember(org, 'b@example.com', 'admin')
    const lead = await addLead(org, 'lead@example.com')
    const canary = await addCanary(org, 'alerted')
    failSendsTo('a@example.com', 10)

    for (let i = 0; i < 7; i++) await runDailyDigests(new Date(DEC_07_9AM.getTime() + i * 6 * MIN), FAST)
    const [first] = await runsOf(org)
    expect((await deliveriesOf(first.id)).map((d) => d.status)).toEqual(['failed', 'sent'])

    h.send.mockClear()
    await runDailyDigests(DEC_08_9AM, FAST)
    const runs = await runsOf(org)
    // Nothing new: the lead and canary went out to B and stay reported.
    expect(runs[1]).toMatchObject({ local_date: '2026-12-08', status: 'skipped_empty' })
    expect(h.send).not.toHaveBeenCalled()
    expect(await leadNotifiedAt(lead)).toEqual(DEC_07_9AM)
    expect(await canaryReportedAt(canary)).toEqual(DEC_07_9AM)
  })

  it('closes a handed-back run for good, even for a sweep that still reads its date as today', async () => {
    const { runDailyDigests } = await runner()
    const org = await addOrg('Acme')
    const owner = await addMember(org, 'owner@example.com', 'owner')
    await addLead(org, 'lead@example.com')
    h.send.mockResolvedValue(false)

    // R1 for 12-07; its send fails.
    await runDailyDigests(DEC_07_9AM, FAST)
    const [r1] = await runsOf(org)
    expect(r1.local_date).toBe('2026-12-07')
    expect(await deliveryOf(r1.id, owner)).toMatchObject({ status: 'failed', attempts: 1 })

    // R2 for 12-08 hands R1's lead back and closes R1.
    h.send.mockResolvedValue(true)
    await runDailyDigests(DEC_08_9AM, FAST)
    const runs = await runsOf(org)
    expect(runs.map((r) => r.local_date)).toEqual(['2026-12-07', '2026-12-08'])
    expect(runs[1].counts?.leads).toBe(1)
    expect(await deliveryOf(r1.id, owner)).toMatchObject({ status: 'skipped', attempts: 1 })

    // A sweep whose clock still reads 12-07 (one that started just before
    // midnight and finishes after R2's build) finds R1's date current and
    // R1's delivery past the retry gap with tries left. It sends nothing.
    h.send.mockClear()
    const late = await runDailyDigests(at('2026-12-08T04:59:00.000Z'), FAST)
    expect(h.send).not.toHaveBeenCalled()
    expect(late).toMatchObject({ claimed: 0, sent: 0, failed: 0, retryPending: false })
    expect(await deliveryOf(r1.id, owner)).toMatchObject({ status: 'skipped', attempts: 1 })
    expect(await runsOf(org)).toHaveLength(2)
  })

  it('writes no result onto a delivery that was closed while it was being sent', async () => {
    const { runDailyDigests } = await runner()
    const org = await addOrg('Acme')
    const a = await addMember(org, 'a@example.com', 'owner')
    const b = await addMember(org, 'b@example.com', 'admin')
    await addLead(org, 'lead@example.com')

    // While each send is in flight, another connection closes the delivery,
    // as a later build handing the run back would.
    h.send.mockImplementation(async (email: SystemEmail) => {
      const userId = email.to === 'a@example.com' ? a : b
      await side`UPDATE digest_deliveries SET status = 'skipped' WHERE user_id = ${userId}`
      return email.to === 'a@example.com'
    })
    const result = await runDailyDigests(DEC_07_9AM, FAST)
    const [run] = await runsOf(org)
    // A's send went through and B's failed, but neither result is written.
    expect(await deliveryOf(run.id, a)).toMatchObject({ status: 'skipped', sent_at: null })
    expect(await deliveryOf(run.id, b)).toMatchObject({ status: 'skipped', sent_at: null })
    expect(result).toMatchObject({ sent: 0, failed: 0, skipped: 0 })
  })

  it('counts items once on the built day after a failed day and a no_recipients day', async () => {
    const { runDailyDigests } = await runner()
    const org = await addOrg('Acme')
    const owner = await addMember(org, 'owner@example.com', 'owner')
    const lead = await addLead(org, 'lead@example.com')
    const canary = await addCanary(org, 'alerted')
    await addResolvedTicket(org, '2026-12-06T10:00:00.000Z')
    h.send.mockResolvedValue(false)

    await runDailyDigests(DEC_07_9AM, FAST)
    await client`UPDATE memberships SET digest_opted_out = TRUE WHERE user_id = ${owner}`
    await runDailyDigests(DEC_08_9AM, FAST)
    await client`UPDATE memberships SET digest_opted_out = FALSE WHERE user_id = ${owner}`
    h.send.mockReset()
    h.send.mockResolvedValue(true)
    const dec09 = at('2026-12-09T14:05:00.000Z')
    await runDailyDigests(dec09, FAST)

    const runs = await runsOf(org)
    expect(runs.map((r) => [r.local_date, r.status])).toEqual([
      ['2026-12-07', 'built'],
      ['2026-12-08', 'no_recipients'],
      ['2026-12-09', 'built'],
    ])
    expect(runs[2].counts).toMatchObject({ leads: 1, canaries: 1, resolved: 1 })
    // Nobody got 12-07's email, so 12-09's window starts where 12-07's did.
    expect(runs[2].window_start).toEqual(runs[0].window_start)
    expect(sentTo()).toEqual(['owner@example.com'])
    expect(await leadNotifiedAt(lead)).toEqual(dec09)
    expect(await canaryReportedAt(canary)).toEqual(dec09)
    expect(await deliveryOf(runs[0].id, owner)).toMatchObject({ status: 'skipped' })
  })

  it('chains windows across a skipped_empty day with no gap and no overlap', async () => {
    const { runDailyDigests } = await runner()
    const org = await addOrg('Acme')
    await addMember(org, 'owner@example.com', 'owner')
    const minutesBefore = (d: Date, m: number) => new Date(d.getTime() - m * MIN).toISOString()
    // Inside 12-07's window.
    await addResolvedTicket(org, minutesBefore(DEC_07_9AM, 3))

    await runDailyDigests(DEC_07_9AM, FAST)
    await runDailyDigests(DEC_08_9AM, FAST)
    // Committed after 12-08's empty build: one inside 12-08's window (late),
    // one after it.
    await addResolvedTicket(org, minutesBefore(DEC_08_9AM, 3))
    await addResolvedTicket(org, minutesBefore(DEC_08_9AM, 1))
    await runDailyDigests(at('2026-12-09T14:05:00.000Z'), FAST)

    const runs = await runsOf(org)
    expect(runs.map((r) => [r.local_date, r.status])).toEqual([
      ['2026-12-07', 'built'],
      ['2026-12-08', 'skipped_empty'],
      ['2026-12-09', 'built'],
    ])
    expect(runs[0].counts?.resolved).toBe(1)
    // 12-08's window was the next one along, but it reached nobody...
    expect(runs[1].window_start).toEqual(runs[0].window_end)
    // ...so 12-09's starts at the same point and covers both late tickets.
    expect(runs[2].window_start).toEqual(runs[0].window_end)
    expect(runs[2].counts?.resolved).toBe(2)
  })

  it('counts a row resolved just before the build in exactly one email', async () => {
    const { runDailyDigests } = await runner()
    const org = await addOrg('Acme')
    await addMember(org, 'owner@example.com', 'owner')
    await addLead(org, 'lead@example.com')
    // Resolved three minutes before the build: inside the first window.
    await addResolvedTicket(org, new Date(DEC_07_9AM.getTime() - 3 * MIN).toISOString())
    // Resolved one minute before the build: inside the commit lag, so it
    // belongs to the next window.
    await addResolvedTicket(org, new Date(DEC_07_9AM.getTime() - 1 * MIN).toISOString())

    await runDailyDigests(DEC_07_9AM, FAST)
    // One resolved a minute before the build that only commits afterwards.
    await addResolvedTicket(org, new Date(DEC_07_9AM.getTime() - 1 * MIN).toISOString())
    await runDailyDigests(DEC_08_9AM, FAST)

    const runs = await runsOf(org)
    expect(runs[0].window_end).toEqual(new Date(DEC_07_9AM.getTime() - 2 * MIN))
    expect(runs[0].counts?.resolved).toBe(1)
    expect(runs[1].window_start).toEqual(runs[0].window_end)
    expect(runs[1].counts?.resolved).toBe(2)
  })

  it('leaves what a sweep has no time for to the next sweep, losing and doubling nothing', async () => {
    const { runDailyDigests, DIGEST_SWEEP_BUDGET_MS } = await runner()
    const orgIds: number[] = []
    for (const name of ['One', 'Two', 'Three']) {
      const org = await addOrg(name)
      await addMember(org, `${name.toLowerCase()}@example.com`, 'owner')
      await addMember(org, `${name.toLowerCase()}-admin@example.com`, 'admin')
      await addLead(org, 'lead@example.com')
      orgIds.push(org)
    }

    // A fake clock: each build takes 20s, each send 15s.
    let t = 0
    const clock = () => t
    h.afterCount = async () => {
      t += 20_000
    }
    const countHook = h.afterCount
    h.send.mockImplementation(async () => {
      t += 15_000
      return true
    })
    const options = { ...FAST, clock }

    // Builds at 0s and 20s start; at 40s half the 90s budget is not yet
    // passed, so a third starts too and ends at 60s. Sends start at 60s and
    // 75s; at 90s the budget is spent, so the other four wait.
    const first = await runDailyDigests(DEC_07_9AM, options)
    expect(DIGEST_SWEEP_BUDGET_MS).toBe(90_000)
    // Out of send time, so the bot is asked to come back.
    expect(first).toMatchObject({ claimed: 3, built: 3, sent: 2, retryPending: true })
    expect(h.send).toHaveBeenCalledTimes(2)

    // A sweep with the builds taking longer: the third is left for later.
    // Start over: deleting the runs clears the leads' run ids too.
    await client`DELETE FROM digest_runs`
    await client`UPDATE widget_leads SET notified_at = NULL`
    h.send.mockClear()
    t = 0
    h.afterCount = async () => {
      t += 30_000
    }
    const short = await runDailyDigests(DEC_07_9AM, options)
    // Builds start at 0s and 30s; at 60s half the budget has passed.
    expect(short).toMatchObject({ claimed: 2, built: 2, sent: 2, retryPending: true })
    expect((await runsOf(orgIds[2])).length).toBe(0)

    // The next sweeps finish the job: every recipient exactly once.
    h.afterCount = countHook
    let last
    for (let i = 1; i <= 4; i++) {
      t = 0
      last = await runDailyDigests(new Date(DEC_07_9AM.getTime() + i * 2 * MIN), options)
    }
    // With every email sent, the last sweep does not ask the bot back.
    expect(last?.retryPending).toBe(false)
    for (const org of orgIds) {
      const [run] = await runsOf(org)
      expect(run.counts?.leads).toBe(1)
      expect((await deliveriesOf(run.id)).map((d) => [d.status, d.attempts])).toEqual([
        ['sent', 1],
        ['sent', 1],
      ])
    }
    const addresses = sentTo().sort()
    expect(addresses).toHaveLength(6)
    expect(new Set(addresses).size).toBe(6)
  })

  it('spaces sends at least the send interval apart', async () => {
    const { runDailyDigests, DIGEST_SEND_INTERVAL_MS } = await runner()
    const org = await addOrg('Acme')
    for (const n of [1, 2, 3]) await addMember(org, `p${n}@example.com`, n === 1 ? 'owner' : 'admin')
    await addLead(org, 'lead@example.com')

    let t = 0
    const sendTimes: number[] = []
    const waits: number[] = []
    h.send.mockImplementation(async () => {
      sendTimes.push(t)
      t += 100
      return true
    })
    await runDailyDigests(DEC_07_9AM, {
      clock: () => t,
      sleep: async (ms) => {
        waits.push(ms)
        t += ms
      },
    })
    expect(sendTimes).toHaveLength(3)
    expect(waits).toEqual([DIGEST_SEND_INTERVAL_MS - 100, DIGEST_SEND_INTERVAL_MS - 100])
    for (let i = 1; i < sendTimes.length; i++) {
      expect(sendTimes[i] - sendTimes[i - 1]).toBeGreaterThanOrEqual(DIGEST_SEND_INTERVAL_MS)
    }
  })

  it('never marks a lead or canary that changed after the counts were taken', async () => {
    const { runDailyDigests } = await runner()
    const org = await addOrg('Acme')
    await addMember(org, 'owner@example.com', 'owner')
    const counted = await addLead(org, 'counted@example.com')
    const turnsAlerted = await addCanary(org, 'passing')
    let concurrentLead = 0

    // Between the count and the marking, another connection saves a lead and
    // the canary job moves a canary into drift. Both commit at once.
    h.afterCount = async (orgId) => {
      h.afterCount = null
      concurrentLead = await addLead(orgId, 'concurrent@example.com', side)
      await side`UPDATE kb_canary_questions SET drift_state = 'alerted' WHERE id = ${turnsAlerted}`
    }

    await runDailyDigests(DEC_07_9AM, FAST)
    const [run] = await runsOf(org)
    expect(run.counts).toMatchObject({ leads: 1, canaries: 0 })
    expect(await leadNotifiedAt(counted)).toEqual(DEC_07_9AM)
    expect(await leadNotifiedAt(concurrentLead)).toBeNull()
    expect(await canaryReportedAt(turnsAlerted)).toBeNull()

    // Both are in the next day's email.
    await runDailyDigests(DEC_08_9AM, FAST)
    const runs = await runsOf(org)
    expect(runs[1].counts).toMatchObject({ leads: 1, canaries: 1 })
    expect(await leadNotifiedAt(concurrentLead)).toEqual(DEC_08_9AM)
    expect(await canaryReportedAt(turnsAlerted)).toEqual(DEC_08_9AM)
  })

  it('reads the day in New York time for every workspace', async () => {
    const { runDailyDigests } = await runner()
    const org = await addOrg('Acme')
    await addMember(org, 'owner@example.com', 'owner')
    await addLead(org, 'lead@example.com')

    // 03:30Z on 12-08 is 22:30 on 12-07 in New York.
    await runDailyDigests(at('2026-12-08T03:30:00.000Z'), FAST)
    expect((await runsOf(org)).map((r) => r.local_date)).toEqual(['2026-12-07'])
  })

  it('skips Saturday in New York for a weekdays workspace', async () => {
    const { runDailyDigests } = await runner()
    const weekdays = await addOrg('Weekdays', { days: 'weekdays' })
    await addMember(weekdays, 'weekdays@example.com', 'owner')
    await addLead(weekdays, 'lead@example.com')
    const everyDay = await addOrg('Every day')
    await addMember(everyDay, 'every@example.com', 'owner')
    await addLead(everyDay, 'lead@example.com')

    // 14:05Z on Sat 12-05 is 9:05 in New York.
    await runDailyDigests(at('2026-12-05T14:05:00.000Z'), FAST)
    expect(await runsOf(weekdays)).toEqual([])
    expect((await runsOf(everyDay)).map((r) => r.local_date)).toEqual(['2026-12-05'])
    expect(sentTo()).toEqual(['every@example.com'])
  })
})
