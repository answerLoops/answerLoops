import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import * as dbSchema from '@/lib/db/schema'

/**
 * Daily email recipients against a real PostgreSQL: only current members of
 * the workspace, with a usable email, who pass the role/approval/opt-out rule,
 * in the order they joined. Removing a membership or opting out takes effect
 * on the very next lookup, which is what the sender relies on before a retry.
 */

const h = vi.hoisted(() => ({ getDb: vi.fn() }))
vi.mock('@/lib/db/drizzle', () => ({ getDb: h.getDb }))

const migrationSql = fs.readFileSync(path.resolve('drizzle', '0104_daily_digest_settings.sql'), 'utf8')
const statements = (sql: string) => sql.split('--> statement-breakpoint').filter((part) => part.trim())
const url = process.env.TEST_ACTIVITY_DATABASE_URL
const schema = `digest_recipients_${randomUUID().replaceAll('-', '')}`

describe('daily digest recipients', () => {
  it('is selected by the PostgreSQL CI job', () => {
    expect(import.meta.url).toMatch(/\.postgres\.test\.ts$/)
    expect(fs.readFileSync('.github/workflows/ci.yml', 'utf8')).toContain('tests/unit/*.postgres.test.ts')
  })
})

describe.skipIf(!url)('daily digest recipients on PostgreSQL', () => {
  let admin: postgres.Sql
  let client: postgres.Sql
  const r = () => import('@/lib/digest/recipients')

  const ids = {
    org: 0,
    otherOrg: 0,
    owner: 0,
    optedOutAdmin: 0,
    approvedMember: 0,
    unapprovedMember: 0,
    nullEmailMember: 0,
    blankEmailMember: 0,
    otherOwner: 0,
  }

  async function addUser(email: string | null): Promise<number> {
    const [row] = await client<{ id: number }[]>`INSERT INTO users (email) VALUES (${email}) RETURNING id`
    return row.id
  }

  async function addMembership(
    userId: number,
    orgId: number,
    role: string,
    createdAt: string,
    flags: { approved?: boolean; optedOut?: boolean } = {}
  ): Promise<void> {
    await client`
      INSERT INTO memberships (user_id, org_id, role, created_at, digest_approved, digest_opted_out)
      VALUES (${userId}, ${orgId}, ${role}, ${createdAt}, ${flags.approved ?? false}, ${flags.optedOut ?? false})
    `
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
    // The tables the lookup reads, cut down to the columns it touches. The
    // digest columns come from the real migration.
    await client.unsafe(`
      CREATE TABLE orgs (id SERIAL PRIMARY KEY, name TEXT NOT NULL, deleted_at TIMESTAMPTZ);
      CREATE TABLE users (id SERIAL PRIMARY KEY, email TEXT UNIQUE);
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
    ids.optedOutAdmin = await addUser('admin@example.com')
    ids.approvedMember = await addUser('approved@example.com')
    ids.unapprovedMember = await addUser('unapproved@example.com')
    ids.nullEmailMember = await addUser(null)
    ids.blankEmailMember = await addUser('  ')
    ids.otherOwner = await addUser('other-owner@example.com')

    // The approved member's row is inserted first (lower id) but joined later,
    // so the result order has to come from created_at, not insertion order.
    await addMembership(ids.approvedMember, ids.org, 'member', '2026-02-01T00:00:00.000Z', { approved: true })
    await addMembership(ids.owner, ids.org, 'owner', '2026-01-01T00:00:00.000Z')
    await addMembership(ids.optedOutAdmin, ids.org, 'admin', '2026-01-02T00:00:00.000Z', { optedOut: true })
    await addMembership(ids.unapprovedMember, ids.org, 'member', '2026-01-03T00:00:00.000Z')
    await addMembership(ids.nullEmailMember, ids.org, 'member', '2026-01-04T00:00:00.000Z', { approved: true })
    await addMembership(ids.blankEmailMember, ids.org, 'member', '2026-01-05T00:00:00.000Z', { approved: true })
    await addMembership(ids.otherOwner, ids.otherOrg, 'owner', '2025-12-01T00:00:00.000Z')
  })

  afterAll(async () => {
    if (admin) await admin`DROP SCHEMA IF EXISTS ${admin(schema)} CASCADE`
    await client?.end()
    await admin?.end()
  })

  it('returns only the owner and the approved member, in the order they joined', async () => {
    const { getDigestRecipients } = await r()
    expect(await getDigestRecipients(ids.org)).toEqual([
      { userId: ids.owner, email: 'owner@example.com', kind: 'admin' },
      { userId: ids.approvedMember, email: 'approved@example.com', kind: 'member' },
    ])
  })

  it('breaks a created_at tie by membership id', async () => {
    const { getDigestRecipients } = await r()
    const [org] = await client<{ id: number }[]>`INSERT INTO orgs (name) VALUES ('Tie') RETURNING id`
    const a = await addUser('tie-a@example.com')
    const b = await addUser('tie-b@example.com')
    await addMembership(b, org.id, 'admin', '2026-03-01T00:00:00.000Z')
    await addMembership(a, org.id, 'owner', '2026-03-01T00:00:00.000Z')
    expect((await getDigestRecipients(org.id)).map((x) => x.userId)).toEqual([b, a])
  })

  it('accepts a transaction in place of the default connection', async () => {
    const { getDigestRecipients, isStillDigestRecipient } = await r()
    const db = drizzle(client, { schema: dbSchema })
    await db.transaction(async (tx) => {
      expect((await getDigestRecipients(ids.org, tx)).map((x) => x.userId)).toEqual([ids.owner, ids.approvedMember])
      expect(await isStillDigestRecipient(ids.org, ids.owner, tx)).toBe(true)
    })
  })

  it('answers isStillDigestRecipient with the same rule, for this workspace only', async () => {
    const { isStillDigestRecipient } = await r()
    expect(await isStillDigestRecipient(ids.org, ids.owner)).toBe(true)
    expect(await isStillDigestRecipient(ids.org, ids.approvedMember)).toBe(true)
    expect(await isStillDigestRecipient(ids.org, ids.optedOutAdmin)).toBe(false)
    expect(await isStillDigestRecipient(ids.org, ids.unapprovedMember)).toBe(false)
    expect(await isStillDigestRecipient(ids.org, ids.nullEmailMember)).toBe(false)
    expect(await isStillDigestRecipient(ids.org, ids.blankEmailMember)).toBe(false)
    expect(await isStillDigestRecipient(ids.org, ids.otherOwner)).toBe(false)
    expect(await isStillDigestRecipient(ids.otherOrg, ids.owner)).toBe(false)
    expect(await isStillDigestRecipient(ids.otherOrg, ids.otherOwner)).toBe(true)
  })

  it('answers getDigestRecipient with the same rule, returning the trimmed address and footer kind', async () => {
    const { getDigestRecipient, isStillDigestRecipient } = await r()
    expect(await getDigestRecipient(ids.org, ids.owner)).toEqual({
      userId: ids.owner,
      email: 'owner@example.com',
      kind: 'admin',
    })
    expect(await getDigestRecipient(ids.org, ids.approvedMember)).toEqual({
      userId: ids.approvedMember,
      email: 'approved@example.com',
      kind: 'member',
    })
    for (const [orgId, userId] of [
      [ids.org, ids.optedOutAdmin],
      [ids.org, ids.unapprovedMember],
      [ids.org, ids.nullEmailMember],
      [ids.org, ids.blankEmailMember],
      [ids.org, ids.otherOwner],
      [ids.otherOrg, ids.owner],
      [ids.otherOrg, ids.otherOwner],
    ]) {
      const recipient = await getDigestRecipient(orgId, userId)
      expect(recipient !== null, `${orgId}/${userId}`).toBe(await isStillDigestRecipient(orgId, userId))
    }
  })

  it('drops a member as soon as their membership is removed', async () => {
    const { getDigestRecipients, isStillDigestRecipient } = await r()
    await client`DELETE FROM memberships WHERE user_id = ${ids.approvedMember} AND org_id = ${ids.org}`
    expect(await isStillDigestRecipient(ids.org, ids.approvedMember)).toBe(false)
    expect(await getDigestRecipients(ids.org)).toEqual([
      { userId: ids.owner, email: 'owner@example.com', kind: 'admin' },
    ])
  })

  it('sends nothing for a workspace that has been deleted', async () => {
    const { getDigestRecipients, isStillDigestRecipient } = await r()
    await client`UPDATE orgs SET deleted_at = now() WHERE id = ${ids.org}`
    try {
      expect(await isStillDigestRecipient(ids.org, ids.owner)).toBe(false)
      expect(await getDigestRecipients(ids.org)).toEqual([])
    } finally {
      await client`UPDATE orgs SET deleted_at = NULL WHERE id = ${ids.org}`
    }
    // Restored, the owner is a recipient again, so the deletion was the only cause.
    expect(await isStillDigestRecipient(ids.org, ids.owner)).toBe(true)
  })

  it('drops the owner as soon as they opt out', async () => {
    const { getDigestRecipients, isStillDigestRecipient } = await r()
    await client`
      UPDATE memberships SET digest_opted_out = TRUE WHERE user_id = ${ids.owner} AND org_id = ${ids.org}
    `
    expect(await isStillDigestRecipient(ids.org, ids.owner)).toBe(false)
    expect(await getDigestRecipients(ids.org)).toEqual([])
  })
})
