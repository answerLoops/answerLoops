import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { getTableConfig, PgTable } from 'drizzle-orm/pg-core'
import { is, sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import * as tables from '@/lib/db/schema'

/**
 * Membership integrity against a real PostgreSQL: the 0096 migration, the
 * idempotent join, and accepting an invitation for someone whose starter
 * workspace already has a trial subscription.
 *
 * Every table in the Drizzle schema is created in a throwaway schema with its
 * real primary keys, unique columns and foreign keys (including their ON
 * DELETE actions), so the org removal meets the same constraints it does in
 * production. Vector columns are stored as text; nothing here reads them.
 */

const state = vi.hoisted(() => ({ getDb: vi.fn() }))
vi.mock('@/lib/db/drizzle', () => state)

const url = process.env.TEST_ACTIVITY_DATABASE_URL
const schema = `members_${randomUUID().replaceAll('-', '')}`

const allTables: PgTable[] = (Object.values(tables) as unknown[]).filter((t): t is PgTable => is(t, PgTable))

function createTableSql(table: PgTable): string {
  const config = getTableConfig(table)
  const columns = config.columns.map((c) => {
    if (c.name === 'id' && c.getSQLType() === 'serial') return '"id" serial'
    const type = c.getSQLType().startsWith('vector') ? 'text' : c.getSQLType()
    const parts = [`"${c.name}" ${type}`]
    if (c.isUnique) parts.push('UNIQUE')
    return parts.join(' ')
  })
  const pkColumns = config.columns.filter((c) => c.primary).map((c) => `"${c.name}"`)
  const constraints = [
    ...(pkColumns.length ? [`PRIMARY KEY (${pkColumns.join(', ')})`] : []),
    ...config.primaryKeys.map((pk) => `PRIMARY KEY (${pk.columns.map((c) => `"${c.name}"`).join(', ')})`),
    ...config.uniqueConstraints.map((u) => `UNIQUE (${u.columns.map((c) => `"${c.name}"`).join(', ')})`),
  ]
  return `CREATE TABLE "${config.name}" (${[...columns, ...constraints].join(', ')})`
}

function foreignKeySql(table: PgTable): string[] {
  const config = getTableConfig(table)
  return config.foreignKeys.map((fk) => {
    const ref = fk.reference()
    const onDelete = fk.onDelete ? ` ON DELETE ${fk.onDelete}` : ''
    return (
      `ALTER TABLE "${config.name}" ADD FOREIGN KEY (${ref.columns.map((c) => `"${c.name}"`).join(', ')}) ` +
      `REFERENCES "${getTableConfig(ref.foreignTable).name}" (${ref.foreignColumns.map((c) => `"${c.name}"`).join(', ')})${onDelete}`
    )
  })
}

describe.skipIf(!url)('membership integrity on PostgreSQL', () => {
  let admin: postgres.Sql
  let client: postgres.Sql
  let db: ReturnType<typeof drizzle>

  // Runs the migration the way lib/db/migrate.ts does: one execute per chunk.
  const runMigration0096 = async () => {
    const content = await readFile('drizzle/0096_membership_uniqueness.sql', 'utf8')
    for (const stmt of content.split('--> statement-breakpoint').map((s) => s.trim()).filter(Boolean)) {
      await db.execute(sql.raw(stmt))
    }
  }

  const q = <T = Record<string, unknown>>(text: string, params: (string | number | null)[] = []) =>
    client.unsafe(text, params) as unknown as Promise<T[]>

  beforeAll(async () => {
    admin = postgres(url!, { max: 1, onnotice: () => {} })
    await admin`CREATE SCHEMA ${admin(schema)}`
    client = postgres(url!, {
      prepare: false,
      onnotice: () => {},
      connection: { search_path: `${schema},pg_catalog`, lock_timeout: 5_000, statement_timeout: 8_000 },
    })
    db = drizzle(client)
    state.getDb.mockReturnValue(db)
    for (const t of allTables) await client.unsafe(createTableSql(t))
    for (const t of allTables) for (const stmt of foreignKeySql(t)) await client.unsafe(stmt)
  })

  afterAll(async () => {
    await client?.end()
    await admin?.unsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`)
    await admin?.end()
  })

  beforeEach(async () => {
    const names = allTables.map((t) => `"${getTableConfig(t).name}"`).join(', ')
    await client.unsafe(`DROP INDEX IF EXISTS memberships_user_org_unique`)
    await client.unsafe(`DROP INDEX IF EXISTS idx_memberships_org_id`)
    await client.unsafe(`DROP TRIGGER IF EXISTS fail_org_delete ON orgs`)
    await client.unsafe(`TRUNCATE ${names} RESTART IDENTITY CASCADE`)
  })

  const seedUsersAndOrgs = async () => {
    await q(`INSERT INTO users (id, email) VALUES (5, 'invitee@example.com'), (6, 'owner@example.com')`)
    await q(`INSERT INTO orgs (id, name, onboarded_at) VALUES (42, 'Invited', '2026-01-01'), (77, 'My Workspace', NULL)`)
  }

  it('collapses duplicates to the highest role, then the earliest row, and then refuses new duplicates', async () => {
    await seedUsersAndOrgs()
    await q(`INSERT INTO memberships (id, user_id, org_id, role, created_at) VALUES
      (1, 5, 42, 'member', '2026-01-02 00:00:00+00'),
      (2, 5, 42, 'owner',  '2026-01-03 00:00:00+00'),
      (3, 5, 42, 'owner',  '2026-01-01 00:00:00+00'),
      (4, 6, 42, 'member', '2026-01-05 00:00:00+00'),
      (5, 6, 42, 'admin',  '2026-01-06 00:00:00+00'),
      (6, 6, 77, 'member', '2026-01-01 00:00:00+00'),
      (7, 6, 77, 'member', '2026-01-01 00:00:00+00')`)

    await runMigration0096()

    expect(await q(`SELECT id, user_id, org_id, role FROM memberships ORDER BY id`)).toEqual([
      { id: 3, user_id: 5, org_id: 42, role: 'owner' },
      { id: 5, user_id: 6, org_id: 42, role: 'admin' },
      { id: 6, user_id: 6, org_id: 77, role: 'member' },
    ])
    await expect(q(`INSERT INTO memberships (user_id, org_id, role) VALUES (5, 42, 'member')`)).rejects.toMatchObject({ code: '23505' })
    const indexes = await q<{ indexname: string }>(
      `SELECT indexname FROM pg_indexes WHERE schemaname = $1 AND tablename = 'memberships' AND indexname <> 'memberships_pkey' ORDER BY indexname`,
      [schema]
    )
    expect(indexes.map((i) => i.indexname)).toEqual(['idx_memberships_org_id', 'memberships_user_org_unique'])

    // A second run is a no-op.
    await runMigration0096()
    expect(await q(`SELECT count(*)::int AS n FROM memberships`)).toEqual([{ n: 3 }])
  })

  it('addMember is idempotent on (user, org), including concurrent calls', async () => {
    await seedUsersAndOrgs()
    await runMigration0096()
    const { addMember } = await import('@/lib/db/queries/members')

    const results = await Promise.all([addMember(5, 42, 'member'), addMember(5, 42, 'member'), addMember(5, 42, 'admin')])

    expect(results.filter(Boolean)).toHaveLength(1)
    expect(await q(`SELECT count(*)::int AS n FROM memberships WHERE user_id = 5 AND org_id = 42`)).toEqual([{ n: 1 }])
  })

  it('removeMember removes the user from that org only', async () => {
    await seedUsersAndOrgs()
    await runMigration0096()
    await q(`INSERT INTO memberships (user_id, org_id, role) VALUES (5, 42, 'member'), (5, 77, 'owner')`)
    const { removeMember } = await import('@/lib/db/queries/members')

    await removeMember(5, 42)

    expect(await q(`SELECT user_id, org_id FROM memberships ORDER BY org_id`)).toEqual([{ user_id: 5, org_id: 77 }])
  })

  describe('accepting an invitation from a starter workspace with a trial', () => {
    const seedInvitee = async () => {
      await seedUsersAndOrgs()
      await runMigration0096()
      await q(`INSERT INTO memberships (user_id, org_id, role) VALUES (6, 42, 'owner'), (5, 77, 'owner')`)
      // What terms acceptance leaves behind: the trial claim and its subscription row.
      await q(`INSERT INTO trial_claims (identity_key, user_id, org_id, ends_at) VALUES ('<identity-hash>', 5, 77, now() + interval '14 days')`)
      await q(`INSERT INTO subscriptions (org_id, plan_id, status) VALUES (77, 'enterprise', 'trialing')`)
      await q(`INSERT INTO invitations (org_id, email, role, token, invited_by, expires_at) VALUES (42, 'invitee@example.com', 'member', 'tok', 6, '2099-01-01')`)
    }

    const join = async () => {
      const { joinOrgFromInvitation } = await import('@/lib/db/queries/members')
      return joinOrgFromInvitation({ userId: 5, orgId: 42, role: 'member', token: 'tok', previousOrgId: 77 })
    }

    it('the trial subscription blocks a bare org delete (the constraint this flow must satisfy)', async () => {
      await seedInvitee()
      await expect(q(`DELETE FROM orgs WHERE id = 77`)).rejects.toMatchObject({ code: '23503' })
    })

    it('joins the invited org and removes the starter workspace with its subscription', async () => {
      await seedInvitee()

      expect(await join()).toEqual({ joined: true, removedOrgId: 77 })

      expect(await q(`SELECT user_id, org_id, role FROM memberships ORDER BY user_id`)).toEqual([
        { user_id: 5, org_id: 42, role: 'member' },
        { user_id: 6, org_id: 42, role: 'owner' },
      ])
      expect(await q(`SELECT id FROM orgs ORDER BY id`)).toEqual([{ id: 42 }])
      expect(await q(`SELECT org_id FROM subscriptions`)).toEqual([])
      // The trial claim stays with the person (it limits them to one trial) and lets go of the org.
      expect(await q(`SELECT user_id, org_id FROM trial_claims`)).toEqual([{ user_id: 5, org_id: null }])
      const [invite] = await q<{ accepted_at: string | null }>(`SELECT accepted_at FROM invitations WHERE token = 'tok'`)
      expect(invite.accepted_at).not.toBeNull()
    })

    it('changes nothing when removing the starter workspace fails', async () => {
      await seedInvitee()
      await q(`CREATE FUNCTION ${schema}.fail_delete() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'simulated failure'; END $$`)
      await q(`CREATE TRIGGER fail_org_delete BEFORE DELETE ON orgs FOR EACH ROW EXECUTE FUNCTION ${schema}.fail_delete()`)

      await expect(join()).rejects.toThrow()

      expect(await q(`SELECT user_id, org_id FROM memberships ORDER BY org_id, user_id`)).toEqual([
        { user_id: 6, org_id: 42 },
        { user_id: 5, org_id: 77 },
      ])
      expect(await q(`SELECT id FROM orgs ORDER BY id`)).toEqual([{ id: 42 }, { id: 77 }])
      expect(await q(`SELECT org_id FROM subscriptions`)).toEqual([{ org_id: 77 }])
      expect(await q(`SELECT accepted_at FROM invitations WHERE token = 'tok'`)).toEqual([{ accepted_at: null }])
      await q(`DROP TRIGGER fail_org_delete ON orgs`)
      await q(`DROP FUNCTION ${schema}.fail_delete()`)
    })

    it('keeps a starter workspace that has a payment-provider customer', async () => {
      await seedInvitee()
      await q(`UPDATE subscriptions SET stripe_customer_id = '<customer-id>' WHERE org_id = 77`)

      expect(await join()).toEqual({ joined: true, removedOrgId: null })

      expect(await q(`SELECT id FROM orgs ORDER BY id`)).toEqual([{ id: 42 }, { id: 77 }])
      expect(await q(`SELECT org_id FROM memberships WHERE user_id = 5 ORDER BY org_id`)).toEqual([{ org_id: 42 }, { org_id: 77 }])
    })

    it('keeps a starter workspace that already has a ticket', async () => {
      await seedInvitee()
      await q(`INSERT INTO tickets (org_id) VALUES (77)`)

      expect(await join()).toEqual({ joined: true, removedOrgId: null })
      expect(await q(`SELECT id FROM orgs ORDER BY id`)).toEqual([{ id: 42 }, { id: 77 }])
    })
  })
})
