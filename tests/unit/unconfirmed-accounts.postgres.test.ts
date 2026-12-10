import { randomUUID } from 'node:crypto'
import { getTableConfig, PgTable } from 'drizzle-orm/pg-core'
import { is } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import * as tables from '@/lib/db/schema'

/**
 * Sign-in no longer creates an account for a new identity, and the sweep
 * removes accounts that an earlier sign-in created but nobody confirmed, along
 * with their untouched starter workspace. Run against a real PostgreSQL.
 *
 * Every table in the Drizzle schema is created in a throwaway schema with its
 * real primary keys, unique columns and foreign keys (including their ON
 * DELETE actions), the same harness as membership-integrity.postgres.test.ts,
 * so the org removal meets the constraints it does in production. Vector
 * columns are stored as text; nothing here reads them.
 */

const state = vi.hoisted(() => ({ getDb: vi.fn(), beginTrial: vi.fn() }))
vi.mock('@/lib/db/drizzle', () => ({ getDb: state.getDb }))
vi.mock('@/lib/auth/signup', () => ({ beginTrial: state.beginTrial }))

const url = process.env.TEST_ACTIVITY_DATABASE_URL
const schema = `unconfirmed_${randomUUID().replaceAll('-', '')}`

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

describe.skipIf(!url)('unconfirmed accounts on PostgreSQL', () => {
  let admin: postgres.Sql
  let client: postgres.Sql

  const q = <T = Record<string, unknown>>(text: string, params: (string | number | null)[] = []) =>
    client.unsafe(text, params) as unknown as Promise<T[]>

  const OLD = '2026-01-01T00:00:00.000Z'
  const NOW = new Date('2026-03-01T00:00:00.000Z')
  const RECENT = new Date(NOW.getTime() - 60 * 60 * 1000).toISOString() // an hour before NOW

  /** A user created by sign-in, owning the starter workspace sign-in made for them. */
  const seedSignedInUser = async (id: number, opts: { createdAt?: string; termsAcceptedAt?: string | null } = {}) => {
    await q(
      `INSERT INTO users (id, email, provider, provider_account_id, created_at, terms_accepted_at) VALUES ($1, $2, 'github', $3, $4, $5)`,
      [id, `user${id}@example.test`, `gh-${id}`, opts.createdAt ?? OLD, opts.termsAcceptedAt ?? null],
    )
    await q(`INSERT INTO orgs (id, name, slug, onboarded_at, created_at) VALUES ($1, 'My Workspace', $2, NULL, $3)`, [id * 10, `org-${id}`, OLD])
    await q(`INSERT INTO memberships (user_id, org_id, role) VALUES ($1, $2, 'owner')`, [id, id * 10])
  }

  const exists = async (userId: number, orgId: number) => ({
    user: (await q(`SELECT 1 FROM users WHERE id = $1`, [userId])).length === 1,
    org: (await q(`SELECT 1 FROM orgs WHERE id = $1`, [orgId])).length === 1,
    membership: (await q(`SELECT 1 FROM memberships WHERE user_id = $1`, [userId])).length > 0,
  })

  beforeAll(async () => {
    admin = postgres(url!, { max: 1, onnotice: () => {} })
    await admin`CREATE SCHEMA ${admin(schema)}`
    client = postgres(url!, {
      prepare: false,
      onnotice: () => {},
      connection: { search_path: `${schema},pg_catalog`, lock_timeout: 5_000, statement_timeout: 8_000 },
    })
    state.getDb.mockReturnValue(drizzle(client))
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
    await client.unsafe(`TRUNCATE ${names} RESTART IDENTITY CASCADE`)
    state.beginTrial.mockReset().mockResolvedValue(undefined)
  })

  describe('signing in', () => {
    it('writes nothing for a brand-new identity when creation is not allowed', async () => {
      const { provisionUser } = await import('@/lib/auth/provision')

      expect(await provisionUser('New@Example.test', 'New', null, 'github', 'gh-new', { createIfMissing: false })).toBeNull()

      expect(await q(`SELECT count(*)::int AS n FROM users`)).toEqual([{ n: 0 }])
      expect(await q(`SELECT count(*)::int AS n FROM orgs`)).toEqual([{ n: 0 }])
      expect(await q(`SELECT count(*)::int AS n FROM memberships`)).toEqual([{ n: 0 }])
      expect(state.beginTrial).not.toHaveBeenCalled()
    })

    it('still resolves an existing identity to its account and workspace', async () => {
      await seedSignedInUser(3, { termsAcceptedAt: null })
      const { provisionUser } = await import('@/lib/auth/provision')

      expect(await provisionUser('user3@example.test', 'Renamed', null, 'github', 'gh-3', { createIfMissing: false }))
        .toEqual({ userId: 3, orgId: 30 })

      expect(await q(`SELECT name FROM users WHERE id = 3`)).toEqual([{ name: 'Renamed' }])
      expect(await q(`SELECT count(*)::int AS n FROM orgs`)).toEqual([{ n: 1 }])
    })
  })

  describe('getUnconfirmedAccounts', () => {
    it('lists only accounts with no terms acceptance that are older than the grace period', async () => {
      await seedSignedInUser(1) // old, never accepted
      await seedSignedInUser(2, { termsAcceptedAt: '2026-01-02T00:00:00Z' }) // old, accepted
      await seedSignedInUser(3, { createdAt: RECENT }) // too recent to touch
      const { getUnconfirmedAccounts } = await import('@/lib/db/queries/unconfirmed-accounts')

      expect(await getUnconfirmedAccounts(NOW)).toEqual([1])
    })
  })

  describe('removeUnconfirmedAccount', () => {
    const remove = async (userId: number) => {
      const { removeUnconfirmedAccount } = await import('@/lib/db/queries/unconfirmed-accounts')
      return removeUnconfirmedAccount(userId)
    }

    it('removes an untouched account with its starter workspace, membership and trial subscription', async () => {
      await seedSignedInUser(1)
      await seedSignedInUser(2) // a bystander that must not be touched
      await q(`INSERT INTO subscriptions (org_id, plan_id, status) VALUES (10, 'enterprise', 'trialing')`)

      expect(await remove(1)).toBe('removed')

      expect(await exists(1, 10)).toEqual({ user: false, org: false, membership: false })
      expect(await q(`SELECT count(*)::int AS n FROM subscriptions`)).toEqual([{ n: 0 }])
      expect(await exists(2, 20)).toEqual({ user: true, org: true, membership: true })
    })

    it('clears the account as inviter on another workspace instead of failing the delete', async () => {
      await seedSignedInUser(1)
      await seedSignedInUser(2)
      await q(`INSERT INTO invitations (org_id, email, role, token, invited_by, expires_at) VALUES (20, 'x@example.test', 'member', 'tok', 1, '2099-01-01')`)

      expect(await remove(1)).toBe('removed')

      expect(await q(`SELECT org_id, invited_by FROM invitations WHERE token = 'tok'`)).toEqual([{ org_id: 20, invited_by: null }])
    })

    it('keeps an account that has accepted the terms', async () => {
      await seedSignedInUser(1, { termsAcceptedAt: '2026-01-02T00:00:00Z' })
      expect(await remove(1)).toBe('kept')
      expect(await exists(1, 10)).toEqual({ user: true, org: true, membership: true })
    })

    it('keeps an account whose workspace already has a ticket', async () => {
      await seedSignedInUser(1)
      await q(`INSERT INTO tickets (org_id) VALUES (10)`)
      expect(await remove(1)).toBe('kept')
      expect(await exists(1, 10)).toEqual({ user: true, org: true, membership: true })
    })

    it('keeps an account whose workspace has an integration', async () => {
      await seedSignedInUser(1)
      await q(`INSERT INTO integrations (org_id, platform) VALUES (10, 'slack')`)
      expect(await remove(1)).toBe('kept')
      expect(await exists(1, 10)).toEqual({ user: true, org: true, membership: true })
    })

    it('keeps an account whose workspace has paid billing', async () => {
      await seedSignedInUser(1)
      await q(`INSERT INTO subscriptions (org_id, plan_id, status, stripe_customer_id) VALUES (10, 'pro', 'active', '<customer-id>')`)
      expect(await remove(1)).toBe('kept')
      expect(await exists(1, 10)).toEqual({ user: true, org: true, membership: true })
      expect(await q(`SELECT count(*)::int AS n FROM subscriptions`)).toEqual([{ n: 1 }])
    })

    it('keeps an account whose workspace has a paid subscription id', async () => {
      await seedSignedInUser(1)
      await q(`INSERT INTO subscriptions (org_id, plan_id, status, stripe_subscription_id) VALUES (10, 'pro', 'active', '<subscription-id>')`)
      expect(await remove(1)).toBe('kept')
      expect(await exists(1, 10)).toEqual({ user: true, org: true, membership: true })
    })

    it('keeps an account whose workspace has been onboarded', async () => {
      await seedSignedInUser(1)
      await q(`UPDATE orgs SET onboarded_at = '2026-01-03' WHERE id = 10`)
      expect(await remove(1)).toBe('kept')
      expect(await exists(1, 10)).toEqual({ user: true, org: true, membership: true })
    })

    it('keeps an account that is a member of someone else\'s workspace', async () => {
      await seedSignedInUser(1)
      await seedSignedInUser(2, { termsAcceptedAt: '2026-01-02T00:00:00Z' })
      await q(`INSERT INTO memberships (user_id, org_id, role) VALUES (1, 20, 'member')`)

      expect(await remove(1)).toBe('kept')

      expect(await exists(1, 10)).toEqual({ user: true, org: true, membership: true })
      expect(await q(`SELECT user_id, org_id, role FROM memberships ORDER BY user_id, org_id`)).toEqual([
        { user_id: 1, org_id: 10, role: 'owner' },
        { user_id: 1, org_id: 20, role: 'member' },
        { user_id: 2, org_id: 20, role: 'owner' },
      ])
    })

    it('keeps an account whose workspace has a second member', async () => {
      await seedSignedInUser(1)
      await seedSignedInUser(2, { termsAcceptedAt: '2026-01-02T00:00:00Z' })
      await q(`INSERT INTO memberships (user_id, org_id, role) VALUES (2, 10, 'member')`)

      expect(await remove(1)).toBe('kept')
      expect(await exists(1, 10)).toEqual({ user: true, org: true, membership: true })
    })

    it('reports kept for an account that no longer exists', async () => {
      expect(await remove(404)).toBe('kept')
    })
  })
})
