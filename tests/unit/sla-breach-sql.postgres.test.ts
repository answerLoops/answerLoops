import { randomUUID } from 'node:crypto'
import { and, asc, eq, sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import * as dbSchema from '@/lib/db/schema'
import { tickets } from '@/lib/db/schema'
import type { TicketCardFilter } from '@/lib/db/queries/tickets'

/**
 * SLA breaches counted against a real PostgreSQL. An open ticket can pass its
 * deadline without anything flagging it (checkSlaBreaches only runs when a new
 * ticket arrives), so every reader decides "breached" from the deadline, with
 * the same rule getSLAStatus uses on the ticket page.
 */

const h = vi.hoisted(() => ({ getDb: vi.fn() }))
vi.mock('@/lib/db/drizzle', () => ({ getDb: h.getDb }))

const url = process.env.TEST_ACTIVITY_DATABASE_URL
const schema = `sla_breach_${randomUUID().replaceAll('-', '')}`

// Far enough from the real clock that the database's now() and the JS clock
// in getSLAStatus agree on which side of it each deadline falls.
const PAST = '2020-01-01T00:00:00.000Z'
const PAST_PG_TEXT = '2020-01-01 00:00:00+00'
const FUTURE = '2999-01-01T00:00:00.000Z'
// Every fixture was last updated long ago, so checkSlaBreaches' return value
// (rows flagged in the last minute) holds only the rows it flags itself.
const LONG_AGO = '2020-01-01T00:00:00.000Z'

type Met = 0 | 1 | null

interface Case {
  status: string
  responseDeadline?: string | null
  resolveDeadline?: string | null
  responseMet?: Met
  resolveMet?: Met
}

// Each case is named for what it checks.
const cases = {
  openPastResponseUnflagged: { status: 'open', responseDeadline: PAST },
  inProgressPastResolveUnflagged: { status: 'in_progress', responseMet: 1, resolveDeadline: PAST },
  openPastResolvePgTextUnflagged: { status: 'open', responseMet: 1, resolveDeadline: PAST_PG_TEXT },
  resolvedPastUnflagged: { status: 'resolved', responseDeadline: PAST, resolveDeadline: PAST },
  closedPastUnflagged: { status: 'closed', resolveDeadline: PAST },
  duplicatePastUnflagged: { status: 'duplicate', responseDeadline: PAST, resolveDeadline: PAST },
  duplicateFlagged: { status: 'duplicate', responseMet: 0 },
  openFutureUnflagged: { status: 'open', responseDeadline: FUTURE, resolveDeadline: FUTURE },
  openPastButMet: { status: 'open', responseDeadline: PAST, responseMet: 1, resolveDeadline: PAST, resolveMet: 1 },
  openFlaggedResponse: { status: 'open', responseDeadline: FUTURE, responseMet: 0 },
  inProgressFlaggedResolve: { status: 'in_progress', resolveMet: 0 },
  // The response target only applies while the ticket is open.
  inProgressPastResponseUnflagged: { status: 'in_progress', responseDeadline: PAST },
  resolvedFlaggedResolve: { status: 'resolved', responseMet: 1, resolveMet: 0 },
  openNoDeadlines: { status: 'open' },
  // Postgres text form with fractional seconds and an offset.
  openPastResponsePgTextOffsetUnflagged: { status: 'open', responseDeadline: '2020-01-01 05:30:00.123456+05:30' },
  // ISO with an offset, and Postgres text with an hours-only negative offset.
  openPastResponseIsoOffsetUnflagged: { status: 'open', responseDeadline: '2020-01-01T00:00:00+05:30' },
  inProgressPastResolvePgTextNegativeUnflagged: { status: 'in_progress', responseMet: 1, resolveDeadline: '2020-01-01 00:00:00-03' },
} satisfies Record<string, Case>

// Deadlines that aren't timestamps count as no deadline in SQL, in
// getSLAStatus and in checkSlaBreaches, so none of these is breached or
// flagged. They live in their own workspace so the checks below can say
// "nothing at all" for it.
const malformedCases = {
  openEmptyDeadlines: { status: 'open', responseDeadline: '', resolveDeadline: '' },
  openGarbageDeadlines: { status: 'open', responseDeadline: 'not a date', resolveDeadline: 'not a date' },
  // JavaScript would roll this over to 1 March; Postgres refuses to cast it.
  openImpossibleDayDeadlines: { status: 'open', responseDeadline: '2020-02-30T00:00:00.000Z', resolveDeadline: '2020-02-30T00:00:00.000Z' },
  // No time zone, so Postgres and JavaScript would read different instants.
  openNoZoneDeadlines: { status: 'open', responseDeadline: '2020-01-01T00:00:00', resolveDeadline: '2020-01-01T00:00:00' },
  inProgressTrailingGarbageDeadline: { status: 'in_progress', resolveDeadline: '2020-01-01T00:00:00Zjunk' },
  // Postgres casts this, but JavaScript reads an hours-only offset after "T" as invalid.
  openHourOnlyIsoOffsetDeadlines: { status: 'open', responseDeadline: '2020-01-01T00:00:00+05', resolveDeadline: '2020-01-01T00:00:00+05' },
  // Postgres refuses offsets past 15:59, so casting this would fail the query.
  openOffsetOutOfRangeDeadlines: { status: 'open', responseDeadline: '2020-01-01T00:00:00+16:00', resolveDeadline: '2020-01-01T00:00:00+16:00' },
} satisfies Record<string, Case>

type CaseName = keyof typeof cases
type MalformedName = keyof typeof malformedCases
const allCases: Record<string, Case> = { ...cases, ...malformedCases }

describe('getSLAStatus with a deadline that is not a timestamp', () => {
  it.each(Object.keys(malformedCases) as MalformedName[])('%s is not breached and has no time remaining', async (name) => {
    const { getSLAStatus } = await import('@/lib/sla/engine')
    const c: Case = malformedCases[name]
    const status = getSLAStatus({
      status: c.status,
      sla_response_deadline: c.responseDeadline ?? null,
      sla_resolve_deadline: c.resolveDeadline ?? null,
      sla_response_met: null,
      sla_resolve_met: null,
    })
    expect(status).toEqual({
      responseBreached: false,
      resolveBreached: false,
      anyBreached: false,
      responseRemainingMs: null,
      resolveRemainingMs: null,
    })
  })

  it('still reads a valid ISO string and the Postgres text form', async () => {
    const { getSLAStatus } = await import('@/lib/sla/engine')
    const base = { status: 'open', sla_response_met: null, sla_resolve_met: null } as const
    expect(getSLAStatus({ ...base, sla_response_deadline: PAST, sla_resolve_deadline: PAST_PG_TEXT })).toMatchObject({
      responseBreached: true,
      resolveBreached: true,
    })
  })
})

describe.skipIf(!url)('SLA breach conditions on PostgreSQL', () => {
  let admin: postgres.Sql
  let client: postgres.Sql
  let db: ReturnType<typeof drizzle<typeof dbSchema>>

  const ids = { org: 0, decoy: 0, malformed: 0 }
  const idOf = {} as Record<CaseName, number>
  const nameOf = new Map<number, string>()

  async function addTicket(orgId: number, c: Case): Promise<number> {
    const [row] = await client<{ id: number }[]>`
      INSERT INTO tickets (org_id, status, sla_response_deadline, sla_resolve_deadline, sla_response_met, sla_resolve_met, updated_at)
      VALUES (${orgId}, ${c.status}, ${c.responseDeadline ?? null}, ${c.resolveDeadline ?? null},
        ${c.responseMet ?? null}, ${c.resolveMet ?? null}, ${LONG_AGO})
      RETURNING id
    `
    return row.id
  }

  /** Case names whose ticket is in `rows`, sorted, so failures name the case. */
  const names = (rows: { id: number }[]) => rows.map((r) => nameOf.get(r.id) ?? `other:${r.id}`).sort()

  async function matching(filter: TicketCardFilter, orgId = ids.org) {
    const { ticketCardConditions } = await import('@/lib/db/queries/tickets')
    const rows = await db
      .select({ id: tickets.id })
      .from(tickets)
      .where(and(eq(tickets.orgId, orgId), ticketCardConditions[filter]))
      .orderBy(asc(tickets.id))
    return names(rows)
  }

  function slaStatusOf(name: string) {
    const c: Case = allCases[name]
    return {
      status: c.status,
      sla_response_deadline: c.responseDeadline ?? null,
      sla_resolve_deadline: c.resolveDeadline ?? null,
      sla_response_met: c.responseMet ?? null,
      sla_resolve_met: c.resolveMet ?? null,
    }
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

    // The tickets table cut down to the columns these readers touch. The
    // deadlines are text, as in lib/db/schema.ts.
    await client.unsafe(`
      CREATE TABLE orgs (id SERIAL PRIMARY KEY, name TEXT NOT NULL);
      CREATE TABLE tickets (
        id SERIAL PRIMARY KEY,
        org_id INTEGER NOT NULL REFERENCES orgs(id),
        org_ticket_number INTEGER,
        status TEXT NOT NULL DEFAULT 'open',
        sla_response_deadline TEXT,
        sla_resolve_deadline TEXT,
        sla_response_met INTEGER,
        sla_resolve_met INTEGER,
        first_response_at TEXT,
        created_at TEXT NOT NULL DEFAULT now(),
        updated_at TEXT NOT NULL DEFAULT now()
      );
    `)
    const [org] = await client<{ id: number }[]>`INSERT INTO orgs (name) VALUES ('Counted') RETURNING id`
    const [decoy] = await client<{ id: number }[]>`INSERT INTO orgs (name) VALUES ('Decoy') RETURNING id`
    const [malformed] = await client<{ id: number }[]>`INSERT INTO orgs (name) VALUES ('Malformed') RETURNING id`
    ids.org = org.id
    ids.decoy = decoy.id
    ids.malformed = malformed.id

    for (const name of Object.keys(cases) as CaseName[]) {
      idOf[name] = await addTicket(ids.org, cases[name])
      nameOf.set(idOf[name], name)
    }
    for (const name of Object.keys(malformedCases) as MalformedName[]) {
      nameOf.set(await addTicket(ids.malformed, malformedCases[name]), name)
    }
    // Breached tickets in another workspace never count here.
    await addTicket(ids.decoy, cases.openPastResponseUnflagged)
    await addTicket(ids.decoy, cases.inProgressFlaggedResolve)
  })

  afterAll(async () => {
    if (admin) await admin`DROP SCHEMA IF EXISTS ${admin(schema)} CASCADE`
    await client?.end()
    await admin?.end()
  })

  it('agrees with getSLAStatus on every case', async () => {
    const { slaResponseBreachedSql, slaResolveBreachedSql } = await import('@/lib/sla/breach-sql')
    const { getSLAStatus } = await import('@/lib/sla/engine')
    const rows = await db
      .select({
        id: tickets.id,
        response: sql<boolean>`${slaResponseBreachedSql}`,
        resolve: sql<boolean>`${slaResolveBreachedSql}`,
      })
      .from(tickets)
      .where(sql`${tickets.orgId} IN (${ids.org}, ${ids.malformed})`)
    expect(rows).toHaveLength(Object.keys(allCases).length)
    for (const row of rows) {
      const name = nameOf.get(row.id)!
      const js = getSLAStatus(slaStatusOf(name))
      expect({ name, response: row.response, resolve: row.resolve }).toEqual({
        name,
        response: js.responseBreached,
        resolve: js.resolveBreached,
      })
    }
  })

  it('counts an unflagged past-deadline ticket as past target', async () => {
    expect(await matching('pastTarget')).toEqual(
      [
        'inProgressFlaggedResolve',
        'inProgressPastResolveUnflagged',
        'openFlaggedResponse',
        'inProgressPastResolvePgTextNegativeUnflagged',
        'openPastResolvePgTextUnflagged',
        'openPastResponseIsoOffsetUnflagged',
        'openPastResponsePgTextOffsetUnflagged',
        'openPastResponseUnflagged',
      ].sort()
    )
  })

  it('counts an unflagged past-deadline ticket as an SLA breach, still leaving out duplicates', async () => {
    expect(await matching('slaBreached')).toEqual(
      [
        'inProgressFlaggedResolve',
        'inProgressPastResolveUnflagged',
        'openFlaggedResponse',
        'inProgressPastResolvePgTextNegativeUnflagged',
        'openPastResolvePgTextUnflagged',
        'openPastResponseIsoOffsetUnflagged',
        'openPastResponsePgTextOffsetUnflagged',
        'openPastResponseUnflagged',
        'resolvedFlaggedResolve',
      ].sort()
    )
  })

  it('lists unflagged past-deadline tickets in getSLABreachedTickets, with the same rule as the conditions', async () => {
    const { getSLABreachedTickets } = await import('@/lib/db/queries/tickets')
    const listed = names(await getSLABreachedTickets(ids.org))
    expect(listed).toEqual(
      [
        'inProgressFlaggedResolve',
        'inProgressPastResolveUnflagged',
        'openFlaggedResponse',
        'inProgressPastResolvePgTextNegativeUnflagged',
        'openPastResolvePgTextUnflagged',
        'openPastResponseIsoOffsetUnflagged',
        'openPastResponsePgTextOffsetUnflagged',
        'openPastResponseUnflagged',
      ].sort()
    )

    // The list is the SLA rule restricted to unresolved tickets.
    const { getSLAStatus } = await import('@/lib/sla/engine')
    const fromJs = (Object.keys(cases) as CaseName[])
      .filter((name) => !['resolved', 'closed', 'duplicate'].includes(cases[name].status))
      .filter((name) => getSLAStatus(slaStatusOf(name)).anyBreached)
      .sort()
    expect(listed).toEqual(fromJs)
  })

  it('counts unflagged past-deadline tickets in the analytics breaches, once each', async () => {
    const { getSLAStats } = await import('@/lib/db/queries/analytics')
    const { getSLAStatus } = await import('@/lib/sla/engine')
    const stats = await getSLAStats(ids.org)

    const counted = (Object.keys(cases) as CaseName[]).filter((name) => cases[name].status !== 'duplicate')
    const tally = (pick: (name: CaseName) => boolean) => counted.filter(pick).length
    expect(stats).toMatchObject({
      responseMet: tally((n) => slaStatusOf(n).sla_response_met === 1),
      responseBreached: tally((n) => getSLAStatus(slaStatusOf(n)).responseBreached),
      resolveMet: tally((n) => slaStatusOf(n).sla_resolve_met === 1),
      resolveBreached: tally((n) => getSLAStatus(slaStatusOf(n)).resolveBreached),
    })
    // The same numbers, written out.
    expect(stats).toMatchObject({ responseMet: 5, responseBreached: 4, resolveMet: 1, resolveBreached: 5 })

    // A ticket met on time is never also breached, so met plus breached is a
    // count of distinct tickets.
    for (const name of counted) {
      const c = slaStatusOf(name)
      const s = getSLAStatus(c)
      expect(c.sla_response_met === 1 && s.responseBreached).toBe(false)
      expect(c.sla_resolve_met === 1 && s.resolveBreached).toBe(false)
    }
  })

  it('counts nothing for deadlines that are not timestamps, and does not fail the query', async () => {
    const { getSLABreachedTickets } = await import('@/lib/db/queries/tickets')
    const { getSLAStats } = await import('@/lib/db/queries/analytics')
    expect(await matching('pastTarget', ids.malformed)).toEqual([])
    expect(await matching('slaBreached', ids.malformed)).toEqual([])
    expect(await getSLABreachedTickets(ids.malformed)).toEqual([])
    expect(await getSLAStats(ids.malformed)).toMatchObject({
      responseMet: 0,
      responseBreached: 0,
      resolveMet: 0,
      resolveBreached: 0,
    })
  })

  it('writes no flag for deadlines that are not timestamps, and the counts stay 0', async () => {
    const { checkSlaBreaches } = await import('@/lib/sla/engine')
    const { getSLAStats } = await import('@/lib/db/queries/analytics')
    expect(await checkSlaBreaches(ids.malformed)).toEqual([])
    const flags = await client<{ response: number | null; resolve: number | null }[]>`
      SELECT sla_response_met AS response, sla_resolve_met AS resolve FROM tickets WHERE org_id = ${ids.malformed}
    `
    expect(flags).toHaveLength(Object.keys(malformedCases).length)
    expect(flags.every((f) => f.response === null && f.resolve === null)).toBe(true)
    expect(await matching('pastTarget', ids.malformed)).toEqual([])
    expect(await matching('slaBreached', ids.malformed)).toEqual([])
    expect(await getSLAStats(ids.malformed)).toMatchObject({ responseBreached: 0, resolveBreached: 0 })
  })

  it('counts the same once checkSlaBreaches has written the flags', async () => {
    const { getSLAStats } = await import('@/lib/db/queries/analytics')
    const { checkSlaBreaches } = await import('@/lib/sla/engine')

    const before = {
      stats: await getSLAStats(ids.org),
      pastTarget: await matching('pastTarget'),
      slaBreached: await matching('slaBreached'),
    }
    const returned = await checkSlaBreaches(ids.org)
    // It returns the rows it just flagged, and none it flagged before.
    expect(names(returned)).toEqual(
      [
        'inProgressPastResolvePgTextNegativeUnflagged',
        'inProgressPastResolveUnflagged',
        'openPastResolvePgTextUnflagged',
        'openPastResponseIsoOffsetUnflagged',
        'openPastResponsePgTextOffsetUnflagged',
        'openPastResponseUnflagged',
      ].sort()
    )
    const [flagged] = await db
      .select({ n: sql<number>`COUNT(*)::int` })
      .from(tickets)
      .where(
        and(
          eq(tickets.orgId, ids.org),
          sql`${tickets.id} IN (${idOf.openPastResponseUnflagged}, ${idOf.inProgressPastResolveUnflagged})`,
          sql`(${tickets.slaResponseMet} = 0 OR ${tickets.slaResolveMet} = 0)`
        )
      )
    // The flags really were written, so the comparison below is meaningful.
    expect(flagged.n).toBe(2)

    expect({
      stats: await getSLAStats(ids.org),
      pastTarget: await matching('pastTarget'),
      slaBreached: await matching('slaBreached'),
    }).toEqual(before)
  })
})
