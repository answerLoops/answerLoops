import { describe, it, expect, vi, beforeEach } from 'vitest'
import { drizzle } from 'drizzle-orm/pg-proxy'
import { getTableConfig, PgTable } from 'drizzle-orm/pg-core'
import { is } from 'drizzle-orm'
import fs from 'node:fs'
import path from 'node:path'

/**
 * Membership integrity:
 * - each user has at most one membership per org (migration 0096 + schema);
 * - joining is idempotent on (user, org) and removal keys on (user, org);
 * - accepting an invitation writes the membership, marks the invitation
 *   accepted and removes the invitee's untouched starter workspace (with its
 *   trial subscription and every other dependent row) in one transaction.
 *
 * The database is a pg-proxy fake that records every statement. Statements
 * issued through a transaction handle are logged between BEGIN and
 * COMMIT/ROLLBACK markers; anything sent through the pooled handle goes to a
 * separate list, which these tests expect to stay empty for the accept flow.
 * The same paths run against real PostgreSQL in
 * membership-integrity.postgres.test.ts.
 */

type Call = { sql: string; params: unknown[] }

const h = vi.hoisted(() => ({
  tx: [] as Call[],
  outer: [] as Call[],
  // Scripted state the responder reads.
  state: {
    joined: true,
    onboardedAt: null as string | null,
    orgExists: true,
    members: [[5, 'owner']] as unknown[][],
    billing: [[null, null]] as unknown[][],
    hasContent: false,
    failOn: null as RegExp | null,
  },
  auth: vi.fn(),
  unstable_update: vi.fn(async () => undefined),
  redirect: vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`)
  }),
  getInvitationByToken: vi.fn(),
}))

function respond(sql: string): unknown[][] {
  const s = h.state
  if (s.failOn && s.failOn.test(sql)) throw new Error('simulated database failure')
  if (/^insert into "memberships"/.test(sql)) return s.joined ? [[100]] : []
  if (/^select "onboarded_at" from "orgs"/.test(sql)) return s.orgExists ? [[s.onboardedAt]] : []
  if (/^select "user_id", "role" from "memberships"/.test(sql)) return s.members
  if (/^select "stripe_customer_id", "stripe_subscription_id" from "subscriptions"/.test(sql)) return s.billing
  if (/EXISTS \(SELECT 1 FROM "tickets"/.test(sql)) return [[s.hasContent]]
  return []
}

const txDb = drizzle(async (sql: string, params: unknown[]) => {
  h.tx.push({ sql, params })
  return { rows: respond(sql) }
})
const outerDb = drizzle(async (sql: string, params: unknown[]) => {
  h.outer.push({ sql, params })
  return { rows: respond(sql) }
})
const fakeDb = new Proxy(outerDb, {
  get(target, key, receiver) {
    if (key === 'transaction') {
      return async (fn: (tx: typeof txDb) => Promise<unknown>) => {
        h.tx.push({ sql: 'BEGIN', params: [] })
        try {
          const result = await fn(txDb)
          h.tx.push({ sql: 'COMMIT', params: [] })
          return result
        } catch (err) {
          h.tx.push({ sql: 'ROLLBACK', params: [] })
          throw err
        }
      }
    }
    return Reflect.get(target, key, receiver)
  },
})

vi.mock('@/lib/db/drizzle', () => ({ getDb: () => fakeDb }))
vi.mock('@/auth', () => ({ auth: h.auth, unstable_update: h.unstable_update }))
vi.mock('next/navigation', () => ({ redirect: h.redirect }))
vi.mock('next/cache', () => ({ refresh: vi.fn() }))
vi.mock('@/lib/db/queries/invitations', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/db/queries/invitations')>()),
  getInvitationByToken: h.getInvitationByToken,
}))

const INVITED_ORG = 42
const STARTER_ORG = 77
const USER = 5

const sqls = () => h.tx.map((c) => c.sql)
const indexOfSql = (re: RegExp) => sqls().findIndex((s) => re.test(s))
const deletesFrom = (table: string) =>
  h.tx.filter((c) => c.sql.startsWith(`delete from "${table}"`))

beforeEach(() => {
  vi.clearAllMocks()
  h.tx.length = 0
  h.outer.length = 0
  Object.assign(h.state, {
    joined: true,
    onboardedAt: null,
    orgExists: true,
    members: [[USER, 'owner']],
    billing: [[null, null]],
    hasContent: false,
    failOn: null,
  })
  h.redirect.mockImplementation((url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`)
  })
  h.auth.mockResolvedValue({ user: { id: String(USER), email: 'invitee@example.com' }, orgId: STARTER_ORG })
  h.getInvitationByToken.mockResolvedValue({
    id: 1,
    org_id: INVITED_ORG,
    email: 'invitee@example.com',
    role: 'member',
    token: 'tok',
    invited_by: 1,
    expires_at: '2099-01-01T00:00:00.000Z',
    accepted_at: null,
    created_at: '2026-01-01T00:00:00.000Z',
  })
})

describe('drizzle/0096_membership_uniqueness.sql', () => {
  const sql = fs.readFileSync(path.join(process.cwd(), 'drizzle/0096_membership_uniqueness.sql'), 'utf8')
  // The runner (lib/db/migrate.ts) executes each chunk between breakpoints as one statement.
  const chunks = sql.split('--> statement-breakpoint').map((s) => s.trim()).filter(Boolean)
  const code = (chunk: string) => chunk.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n')

  it('is the next migration number', () => {
    const files = fs.readdirSync(path.join(process.cwd(), 'drizzle')).filter((f) => /^\d{4}_.*\.sql$/.test(f)).sort()
    expect(files.filter((f) => f.startsWith('0096_'))).toEqual(['0096_membership_uniqueness.sql'])
  })

  it('removes duplicates and creates the unique index in one statement, under a table lock', () => {
    const first = code(chunks[0])
    expect(first).toMatch(/^DO \$\$/)
    const lock = first.indexOf('LOCK TABLE memberships IN SHARE ROW EXCLUSIVE MODE')
    const dedupe = first.indexOf('DELETE FROM memberships')
    const unique = first.indexOf('CREATE UNIQUE INDEX IF NOT EXISTS memberships_user_org_unique')
    expect(lock).toBeGreaterThan(-1)
    expect(dedupe).toBeGreaterThan(lock)
    expect(unique).toBeGreaterThan(dedupe)
    expect(first).toMatch(/ON memberships \(user_id, org_id\)/)
  })

  it('keeps the highest role, then the earliest row, for each (user_id, org_id)', () => {
    const first = code(chunks[0])
    expect(first).toMatch(/PARTITION BY user_id, org_id/)
    expect(first).toMatch(
      /ORDER BY CASE role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END,\s*created_at,\s*id/
    )
    expect(first).toMatch(/ranked\.rn > 1/)
  })

  it('adds an org_id index idempotently', () => {
    expect(chunks).toHaveLength(2)
    expect(code(chunks[1])).toBe('CREATE INDEX IF NOT EXISTS idx_memberships_org_id ON memberships (org_id);')
  })
})

describe('memberships schema', () => {
  it('declares the same unique and org_id indexes as the migration', async () => {
    const { memberships } = await import('@/lib/db/schema')
    const indexes = getTableConfig(memberships).indexes.map((i) => ({
      name: i.config.name,
      unique: i.config.unique,
      columns: i.config.columns.map((c) => (c as { name: string }).name),
    }))
    expect(indexes).toContainEqual({ name: 'memberships_user_org_unique', unique: true, columns: ['user_id', 'org_id'] })
    expect(indexes).toContainEqual({ name: 'idx_memberships_org_id', unique: false, columns: ['org_id'] })
  })

  it('has no foreign key pointing at memberships, so removing duplicate rows touches nothing else', async () => {
    const schema = await import('@/lib/db/schema')
    const pgTables: PgTable[] = (Object.values(schema) as unknown[]).filter((t): t is PgTable => is(t, PgTable))
    const referencing = pgTables
      .flatMap((t) =>
        getTableConfig(t).foreignKeys
          .filter((fk) => getTableConfig(fk.reference().foreignTable).name === 'memberships')
          .map(() => getTableConfig(t).name)
      )
    expect(referencing).toEqual([])
  })
})

describe('addMember', () => {
  it('ignores a conflict on (user_id, org_id) and reports whether a row was written', async () => {
    const { addMember } = await import('@/lib/db/queries/members')

    expect(await addMember(USER, INVITED_ORG, 'member')).toBe(true)
    h.state.joined = false
    expect(await addMember(USER, INVITED_ORG, 'member')).toBe(false)

    for (const call of h.outer) {
      expect(call.sql).toMatch(/^insert into "memberships"/)
      expect(call.sql).toContain('on conflict ("user_id","org_id") do nothing')
      expect(call.sql).toContain('returning "id"')
    }
    expect(h.outer).toHaveLength(2)
  })
})

describe('removeMember', () => {
  it('deletes by user and org, not by a single membership id', async () => {
    const { removeMember } = await import('@/lib/db/queries/members')

    await removeMember(99, 7)

    expect(h.outer).toHaveLength(1)
    expect(h.outer[0].sql).toBe(
      'delete from "memberships" where ("memberships"."user_id" = $1 and "memberships"."org_id" = $2)'
    )
    expect(h.outer[0].params).toEqual([99, 7])
  })
})

describe('joinOrgFromInvitation', () => {
  const join = async (previousOrgId: number | null = STARTER_ORG) => {
    const { joinOrgFromInvitation } = await import('@/lib/db/queries/members')
    return joinOrgFromInvitation({ userId: USER, orgId: INVITED_ORG, role: 'member', token: 'tok', previousOrgId })
  }

  it('joins, consumes the invitation and removes the starter workspace with its trial, all in one transaction', async () => {
    expect(await join()).toEqual({ joined: true, removedOrgId: STARTER_ORG })

    const all = sqls()
    expect(all[0]).toBe('BEGIN')
    expect(all.at(-1)).toBe('COMMIT')
    expect(h.outer).toEqual([])

    expect(indexOfSql(/^insert into "memberships"/)).toBeGreaterThan(0)
    const invitation = h.tx.find((c) => c.sql.startsWith('update "invitations"'))
    expect(invitation?.params).toContain('tok')

    // The starter org row is locked before anything about it is decided.
    expect(indexOfSql(/^select "onboarded_at" from "orgs" .* for update$/)).toBeGreaterThan(0)

    // Its trial subscription goes with it (the row that used to block the delete).
    expect(deletesFrom('subscriptions').map((c) => c.params)).toEqual([[STARTER_ORG]])
    expect(deletesFrom('memberships').map((c) => c.params)).toEqual([[STARTER_ORG]])
    const orgDelete = indexOfSql(/^delete from "orgs"/)
    expect(h.tx[orgDelete].params).toEqual([STARTER_ORG])
    expect(orgDelete).toBeGreaterThan(indexOfSql(/^delete from "subscriptions"/))
    expect(orgDelete).toBe(all.length - 2)

    // Nothing in the invited org is deleted.
    for (const call of h.tx.filter((c) => c.sql.startsWith('delete'))) expect(call.params).not.toContain(INVITED_ORG)
  })

  it('for an existing member, consumes the invitation and changes nothing else', async () => {
    h.state.joined = false

    expect(await join()).toEqual({ joined: false, removedOrgId: null })

    expect(sqls().filter((s) => s !== 'BEGIN' && s !== 'COMMIT').map((s) => s.split(' ').slice(0, 3).join(' '))).toEqual([
      'insert into "memberships"',
      'update "invitations" set',
    ])
    expect(sqls().at(-1)).toBe('COMMIT')
  })

  it.each([
    ['is onboarded', () => { h.state.onboardedAt = '2026-01-01T00:00:00.000Z' }],
    ['no longer exists', () => { h.state.orgExists = false }],
    ['has another member', () => { h.state.members = [[USER, 'owner'], [6, 'member']] }],
    ['is not owned by this user', () => { h.state.members = [[USER, 'member']] }],
    ['belongs to someone else', () => { h.state.members = [[6, 'owner']] }],
    ['has a payment-provider customer', () => { h.state.billing = [['<customer-id>', null]] }],
    ['has a payment-provider subscription', () => { h.state.billing = [[null, '<subscription-id>']] }],
    ['has content set up in it', () => { h.state.hasContent = true }],
  ])('keeps the previous workspace when it %s', async (_label, arrange) => {
    arrange()

    expect(await join()).toEqual({ joined: true, removedOrgId: null })

    expect(h.tx.filter((c) => c.sql.startsWith('delete'))).toEqual([])
    expect(indexOfSql(/^insert into "memberships"/)).toBeGreaterThan(0)
    expect(sqls().at(-1)).toBe('COMMIT')
  })

  it.each([
    ['there is no previous org', null],
    ['the previous org is the invited org', INVITED_ORG],
  ])('does not look at removing anything when %s', async (_label, previousOrgId) => {
    expect(await join(previousOrgId)).toEqual({ joined: true, removedOrgId: null })

    expect(indexOfSql(/from "orgs"/)).toBe(-1)
    expect(h.tx.filter((c) => c.sql.startsWith('delete'))).toEqual([])
  })

  it('rolls back the membership and invitation when removing the starter workspace fails', async () => {
    h.state.failOn = /^delete from "orgs"/

    await expect(join()).rejects.toThrow()

    expect(sqls().at(-1)).toBe('ROLLBACK')
    expect(sqls()).not.toContain('COMMIT')
    // The membership and invitation writes happened only inside the rolled-back transaction.
    expect(indexOfSql(/^insert into "memberships"/)).toBeGreaterThan(0)
    expect(h.outer).toEqual([])
  })
})

describe('acceptInviteAction', () => {
  it('accepts for a new invitee whose starter workspace has a trial, then switches the session', async () => {
    const { acceptInviteAction } = await import('@/lib/actions/invitations')

    await expect(acceptInviteAction('tok')).rejects.toThrow('NEXT_REDIRECT:/dashboard')

    expect(sqls().at(-1)).toBe('COMMIT')
    expect(deletesFrom('subscriptions').map((c) => c.params)).toEqual([[STARTER_ORG]])
    expect(h.outer).toEqual([])
    expect(h.unstable_update).toHaveBeenCalledWith({ orgId: INVITED_ORG })
    expect(h.redirect).toHaveBeenCalledWith('/dashboard')
  })

  it('leaves the session alone when the transaction fails', async () => {
    h.state.failOn = /^delete from "orgs"/
    const { acceptInviteAction } = await import('@/lib/actions/invitations')

    await expect(acceptInviteAction('tok')).rejects.toThrow()

    expect(sqls().at(-1)).toBe('ROLLBACK')
    expect(h.unstable_update).not.toHaveBeenCalled()
    expect(h.redirect).not.toHaveBeenCalled()
  })
})
