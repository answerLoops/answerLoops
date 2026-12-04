import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * The daily email settings writes against a real PostgreSQL. Each one touches
 * exactly one row in the workspace it was given, even when the same person
 * also belongs to another workspace. Approving never changes an owner or admin
 * row, and none of them reach a workspace the user is not in.
 */

const h = vi.hoisted(() => ({ getDb: vi.fn() }))
vi.mock('@/lib/db/drizzle', () => ({ getDb: h.getDb }))

const migrationSql = fs.readFileSync(path.resolve('drizzle', '0104_daily_digest_settings.sql'), 'utf8')
const statements = (sql: string) => sql.split('--> statement-breakpoint').filter((part) => part.trim())
const url = process.env.TEST_ACTIVITY_DATABASE_URL
const schema = `digest_settings_q_${randomUUID().replaceAll('-', '')}`

describe('daily digest settings queries', () => {
  it('is selected by the PostgreSQL CI job', () => {
    expect(import.meta.url).toMatch(/\.postgres\.test\.ts$/)
    expect(fs.readFileSync('.github/workflows/ci.yml', 'utf8')).toContain('tests/unit/*.postgres.test.ts')
  })
})

describe.skipIf(!url)('daily digest settings queries on PostgreSQL', () => {
  let admin: postgres.Sql
  let client: postgres.Sql
  const q = () => import('@/lib/db/queries/digest-settings')

  const ids = { org: 0, otherOrg: 0, owner: 0, admin: 0, shared: 0, outsider: 0 }

  interface MembershipRow {
    user_id: number
    org_id: number
    role: string
    digest_approved: boolean
    digest_opted_out: boolean
  }

  interface OrgRow {
    id: number
    digest_time_zone: string
    digest_hour: number
    digest_days: string
  }

  const memberships = () =>
    client<MembershipRow[]>`
      SELECT user_id, org_id, role, digest_approved, digest_opted_out
      FROM memberships ORDER BY org_id, user_id
    `
  const orgRows = () =>
    client<OrgRow[]>`SELECT id, digest_time_zone, digest_hour, digest_days FROM orgs ORDER BY id`

  async function addUser(email: string): Promise<number> {
    const [row] = await client<{ id: number }[]>`
      INSERT INTO users (email, name) VALUES (${email}, ${email.split('@')[0]}) RETURNING id
    `
    return row.id
  }

  async function addMembership(userId: number, orgId: number, role: string, createdAt: string): Promise<void> {
    await client`
      INSERT INTO memberships (user_id, org_id, role, created_at) VALUES (${userId}, ${orgId}, ${role}, ${createdAt})
    `
  }

  /** Every row except the ones a test expects to change, before and after. */
  function without(rows: MembershipRow[], userId: number, orgId: number) {
    return rows.filter((r) => !(r.user_id === userId && r.org_id === orgId))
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
    h.getDb.mockReturnValue(drizzle(client))
    // The tables the queries read, cut down to the columns they touch. The
    // digest columns come from the real migration.
    await client.unsafe(`
      CREATE TABLE orgs (id SERIAL PRIMARY KEY, name TEXT NOT NULL, deleted_at TIMESTAMPTZ);
      CREATE TABLE users (id SERIAL PRIMARY KEY, email TEXT UNIQUE, name TEXT, image TEXT);
      CREATE TABLE memberships (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id),
        org_id INTEGER NOT NULL REFERENCES orgs(id),
        role TEXT NOT NULL DEFAULT 'owner',
        created_at TEXT NOT NULL,
        UNIQUE (user_id, org_id)
      );
    `)
    for (const statement of statements(migrationSql)) {
      await client.unsafe(statement)
    }

    const [org] = await client<{ id: number }[]>`INSERT INTO orgs (name) VALUES ('Acme') RETURNING id`
    const [otherOrg] = await client<{ id: number }[]>`INSERT INTO orgs (name) VALUES ('Elsewhere') RETURNING id`
    ids.org = org.id
    ids.otherOrg = otherOrg.id

    ids.owner = await addUser('owner@example.com')
    ids.admin = await addUser('admin@example.com')
    ids.shared = await addUser('shared@example.com')
    ids.outsider = await addUser('outsider@example.com')

    await addMembership(ids.owner, ids.org, 'owner', '2026-01-01T00:00:00.000Z')
    await addMembership(ids.admin, ids.org, 'admin', '2026-01-02T00:00:00.000Z')
    // The same person is a member here and in the other workspace.
    await addMembership(ids.shared, ids.org, 'member', '2026-01-03T00:00:00.000Z')
    await addMembership(ids.shared, ids.otherOrg, 'member', '2026-01-04T00:00:00.000Z')
    await addMembership(ids.outsider, ids.otherOrg, 'owner', '2026-01-05T00:00:00.000Z')
  })

  beforeEach(async () => {
    await client`UPDATE memberships SET digest_approved = FALSE, digest_opted_out = FALSE`
    await client`UPDATE orgs SET digest_time_zone = 'America/New_York', digest_hour = 9, digest_days = 'every_day'`
  })

  afterAll(async () => {
    if (admin) await admin`DROP SCHEMA IF EXISTS ${admin(schema)} CASCADE`
    await client?.end()
    await admin?.end()
  })

  it('reads the default schedule, and null for a workspace that does not exist', async () => {
    const { getDigestSchedule } = await q()
    expect(await getDigestSchedule(ids.org)).toEqual({ timeZone: 'America/New_York', hour: 9, days: 'every_day' })
    expect(await getDigestSchedule(999_999)).toBeNull()
  })

  it('updates the schedule on this workspace only', async () => {
    const { updateDigestSchedule, getDigestSchedule } = await q()
    const before = await orgRows()

    expect(await updateDigestSchedule(ids.org, { timeZone: 'America/Chicago', hour: 7, days: 'weekdays' })).toBe(true)

    expect(await getDigestSchedule(ids.org)).toEqual({ timeZone: 'America/Chicago', hour: 7, days: 'weekdays' })
    const after = await orgRows()
    expect(after.filter((o) => o.id !== ids.org)).toEqual(before.filter((o) => o.id !== ids.org))
  })

  it('reports false for a schedule update on a workspace that does not exist', async () => {
    const { updateDigestSchedule } = await q()
    const before = await orgRows()
    expect(await updateDigestSchedule(999_999, { timeZone: 'UTC', hour: 1, days: 'weekdays' })).toBe(false)
    expect(await orgRows()).toEqual(before)
  })

  it('reads a membership in the given workspace, and null for anyone else', async () => {
    const { getMembershipDigestState } = await q()
    await client`UPDATE memberships SET digest_approved = TRUE WHERE user_id = ${ids.shared} AND org_id = ${ids.otherOrg}`
    expect(await getMembershipDigestState(ids.org, ids.shared)).toEqual({
      role: 'member',
      digestApproved: false,
      digestOptedOut: false,
    })
    expect(await getMembershipDigestState(ids.otherOrg, ids.shared)).toEqual({
      role: 'member',
      digestApproved: true,
      digestOptedOut: false,
    })
    expect(await getMembershipDigestState(ids.org, ids.outsider)).toBeNull()
  })

  it('approves a member in this workspace only, not their row in the other one', async () => {
    const { setMemberDigestApproved } = await q()
    const before = await memberships()

    expect(await setMemberDigestApproved(ids.org, ids.shared, true)).toBe(true)

    const after = await memberships()
    expect(after.find((r) => r.user_id === ids.shared && r.org_id === ids.org)?.digest_approved).toBe(true)
    expect(without(after, ids.shared, ids.org)).toEqual(without(before, ids.shared, ids.org))

    expect(await setMemberDigestApproved(ids.org, ids.shared, false)).toBe(true)
    expect(await memberships()).toEqual(before)
  })

  it('changes nothing for a user who is not in the workspace', async () => {
    const { setMemberDigestApproved } = await q()
    const before = await memberships()
    expect(await setMemberDigestApproved(ids.org, ids.outsider, true)).toBe(false)
    expect(await memberships()).toEqual(before)
  })

  it('never marks an owner or admin as approved', async () => {
    const { setMemberDigestApproved } = await q()
    const before = await memberships()
    expect(await setMemberDigestApproved(ids.org, ids.owner, true)).toBe(false)
    expect(await setMemberDigestApproved(ids.org, ids.admin, true)).toBe(false)
    expect(await memberships()).toEqual(before)
  })

  it('opts a person out in this workspace only, and back in', async () => {
    const { setMyDigestOptOut } = await q()
    const before = await memberships()

    expect(await setMyDigestOptOut(ids.otherOrg, ids.shared, true)).toBe(true)

    const after = await memberships()
    expect(after.find((r) => r.user_id === ids.shared && r.org_id === ids.otherOrg)?.digest_opted_out).toBe(true)
    expect(without(after, ids.shared, ids.otherOrg)).toEqual(without(before, ids.shared, ids.otherOrg))

    expect(await setMyDigestOptOut(ids.otherOrg, ids.shared, false)).toBe(true)
    expect(await memberships()).toEqual(before)
  })

  it('lets an owner opt out of their own workspace', async () => {
    const { setMyDigestOptOut } = await q()
    const before = await memberships()
    expect(await setMyDigestOptOut(ids.org, ids.owner, true)).toBe(true)
    const after = await memberships()
    expect(after.find((r) => r.user_id === ids.owner && r.org_id === ids.org)?.digest_opted_out).toBe(true)
    expect(without(after, ids.owner, ids.org)).toEqual(without(before, ids.owner, ids.org))
  })

  it('opts out nothing for a workspace the person is not in', async () => {
    const { setMyDigestOptOut } = await q()
    const before = await memberships()
    expect(await setMyDigestOptOut(ids.org, ids.outsider, true)).toBe(false)
    expect(await memberships()).toEqual(before)
  })

  it('lists members with both daily email flags', async () => {
    const { getOrgMembers } = await import('@/lib/db/queries/members')
    await client`UPDATE memberships SET digest_approved = TRUE WHERE user_id = ${ids.shared} AND org_id = ${ids.org}`
    await client`UPDATE memberships SET digest_opted_out = TRUE WHERE user_id = ${ids.admin} AND org_id = ${ids.org}`

    const members = await getOrgMembers(ids.org)

    expect(members.map((m) => [m.user_id, m.role, m.digest_approved, m.digest_opted_out])).toEqual([
      [ids.owner, 'owner', false, false],
      [ids.admin, 'admin', false, true],
      [ids.shared, 'member', true, false],
    ])
  })
})
