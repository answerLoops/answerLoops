import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { getTableColumns, sql } from 'drizzle-orm'
import { provisionUser } from '@/lib/auth/provision'
import { runMigrations } from '@/lib/db/migrate'
import { users, orgs, memberships, trialClaims, subscriptions, integrations, discordGuilds } from '@/lib/db/schema'
import { verifyAccountIdentity } from '@/lib/auth/identity'

const state = vi.hoisted(() => ({ getDb: vi.fn(), signupAlert: vi.fn(), welcome: vi.fn() }))
vi.mock('@/lib/db/drizzle', () => ({ getDb: state.getDb }))
vi.mock('@/lib/email/send', () => ({ sendSignupAlertEmail: state.signupAlert, sendWelcomeEmail: state.welcome }))

const url = process.env.TEST_ACTIVITY_DATABASE_URL

const schemaName = `auth_prov_${randomUUID().replaceAll('-', '')}`

describe.skipIf(!url)('Account provisioning & identity uniqueness on PostgreSQL', () => {
  let admin: postgres.Sql
  let client: postgres.Sql
  let db: ReturnType<typeof drizzle>

  beforeAll(async () => {
    admin = postgres(url!, { max: 1, onnotice: () => {} })
    await admin.unsafe(`CREATE SCHEMA ${schemaName}`)

    client = postgres(url!, {
      max: 10,
      prepare: false,
      onnotice: () => {},
      connection: {
        search_path: `${schemaName},pg_catalog`,
        application_name: schemaName,
        lock_timeout: 5_000,
        statement_timeout: 8_000,
      },
    })

    db = drizzle(client)
    state.getDb.mockReturnValue(db)

    const createTable = async (table: any, name: string) => {
      const columns = Object.values(getTableColumns(table)).map((c: any) =>
        c.name === 'id' ? 'id serial primary key' : `"${c.name}" ${c.getSQLType()}`
      )
      await client.unsafe(`CREATE TABLE ${name} (${columns.join(', ')})`)
    }

    await createTable(users, 'users')
    await client.unsafe(`ALTER TABLE users ADD CONSTRAINT users_email_unique UNIQUE (email)`)
    await createTable(orgs, 'orgs')
    await createTable(memberships, 'memberships')
    await createTable(trialClaims, 'trial_claims')
    await createTable(subscriptions, 'subscriptions')
    await client.unsafe(`
      CREATE UNIQUE INDEX trial_identity_unique ON trial_claims (identity_key);
      CREATE UNIQUE INDEX trial_subject_unique ON trial_claims (provider_subject);
      CREATE UNIQUE INDEX subscription_org_unique ON subscriptions (org_id);
    `)

    // Apply migration 0100 (unique index on provider/provider_account_id).
    const migrationSql = fs.readFileSync('drizzle/0100_users_provider_account_unique.sql', 'utf8')
    for (const stmt of migrationSql.split('--> statement-breakpoint')) {
      if (stmt.trim()) {
        await client.unsafe(stmt)
      }
    }
  })

  afterAll(async () => {
    try {
      await admin?.unsafe(`DROP SCHEMA IF EXISTS ${schemaName} CASCADE`)
    } finally {
      await Promise.all([client?.end({ timeout: 5 }), admin?.end({ timeout: 5 })])
    }
  })

  beforeEach(async () => {
    vi.stubEnv('DEPLOYMENT_MODE', 'cloud')
    state.signupAlert.mockReset().mockResolvedValue(undefined)
    state.welcome.mockReset().mockResolvedValue(undefined)
    await client.unsafe(`TRUNCATE subscriptions, trial_claims, memberships, orgs, users RESTART IDENTITY CASCADE`)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('provisions a new Google user and creates their organization and membership', async () => {
    const result = await provisionUser(
      'googleuser@example.com',
      'Google User',
      'https://avatar.google.com/u',
      'google',
      'google-sub-100',
    )

    expect(result.userId).toBe(1)
    expect(result.orgId).toBe(1)

    const [user] = await client<
      { id: number; email: string; provider: string; provider_account_id: string }[]
    >`SELECT id, email, provider, provider_account_id FROM users WHERE id = ${result.userId}`
    expect(user).toBeDefined()
    expect(user.email).toBe('googleuser@example.com')
    expect(user.provider).toBe('google')
    expect(user.provider_account_id).toBe('google-sub-100')

    const [membership] = await client<
      { user_id: number; org_id: number; role: string }[]
    >`SELECT user_id, org_id, role FROM memberships WHERE user_id = ${result.userId}`
    expect(membership).toBeDefined()
    expect(membership.role).toBe('owner')
  })

  it('safely handles concurrent provisioning of the exact same GitHub identity with same email', async () => {
    const results = await Promise.all([
      provisionUser('octocat@github.com', 'Mona', null, 'github', 'gh-12345'),
      provisionUser('octocat@github.com', 'Mona', null, 'github', 'gh-12345'),
    ])

    // Both successful requests resolve the same user ID and organization ID
    expect(results[0].userId).toBe(results[1].userId)
    expect(results[0].orgId).toBe(results[1].orgId)

    // Exactly one user for the provider-scoped identity
    const count = await client<{ count: string }[]>`
      SELECT count(*) as count FROM users WHERE provider = 'github' AND provider_account_id = 'gh-12345'
    `
    expect(Number(count[0].count)).toBe(1)

    // Exactly one newly provisioned workspace
    const orgRows = await client<{ id: number }[]>`SELECT id FROM orgs`
    expect(orgRows).toHaveLength(1)
    expect(orgRows[0].id).toBe(results[0].orgId)

    // Exactly one owner membership
    const membershipRows = await client<{ user_id: number; org_id: number; role: string }[]>`
      SELECT user_id, org_id, role FROM memberships WHERE user_id = ${results[0].userId}
    `
    expect(membershipRows).toHaveLength(1)
    expect(membershipRows[0].role).toBe('owner')
    expect(membershipRows[0].org_id).toBe(results[0].orgId)

    // No orphaned organizations
    const allOrgs = await client<{ count: string }[]>`SELECT count(*) as count FROM orgs`
    const allUsers = await client<{ count: string }[]>`SELECT count(*) as count FROM users`
    expect(Number(allOrgs[0].count)).toBe(Number(allUsers[0].count))
  })

  it('safely handles concurrent provisioning of the same GitHub identity with different verified emails', async () => {
    // Both requests have identical providerAccountId 'gh-concurrent', but different emails.
    // Database unique index on (provider, provider_account_id) ensures only one user row is created.
    const results = await Promise.all([
      provisionUser('first@example.com', 'Dev One', null, 'github', 'gh-concurrent'),
      provisionUser('second@example.com', 'Dev Two', null, 'github', 'gh-concurrent'),
    ])

    // Both successful requests resolve the same user ID and organization ID
    expect(results[0].userId).toBe(results[1].userId)
    expect(results[0].orgId).toBe(results[1].orgId)

    // Exactly one user for the provider-scoped identity
    const rows = await client<
      { id: number; provider: string; provider_account_id: string; email: string }[]
    >`SELECT id, provider, provider_account_id, email FROM users WHERE provider = 'github' AND provider_account_id = 'gh-concurrent'`

    expect(rows).toHaveLength(1)
    expect(rows[0].provider_account_id).toBe('gh-concurrent')

    // Exactly one workspace and one owner membership
    const orgRows = await client<{ id: number }[]>`SELECT id FROM orgs`
    expect(orgRows).toHaveLength(1)
    expect(orgRows[0].id).toBe(results[0].orgId)

    const membershipRows = await client<{ user_id: number; org_id: number; role: string }[]>`
      SELECT user_id, org_id, role FROM memberships WHERE user_id = ${results[0].userId}
    `
    expect(membershipRows).toHaveLength(1)
    expect(membershipRows[0].role).toBe('owner')

    // No orphaned organizations
    const allOrgs = await client<{ count: string }[]>`SELECT count(*) as count FROM orgs`
    const allUsers = await client<{ count: string }[]>`SELECT count(*) as count FROM users`
    expect(Number(allOrgs[0].count)).toBe(Number(allUsers[0].count))
  })

  it('rejects cross-provider email collisions without mutating existing user or workspace', async () => {
    // Google user exists.
    const googleRes = await provisionUser('shared@company.com', 'Alice Google', null, 'google', 'goog-alice')
    expect(googleRes.userId).toBe(1)

    // Snapshot counts before failed attempt.
    const [userCountBefore] = await client<{ c: string }[]>`SELECT count(*) as c FROM users`
    const [orgCountBefore] = await client<{ c: string }[]>`SELECT count(*) as c FROM orgs`
    const [membershipCountBefore] = await client<{ c: string }[]>`SELECT count(*) as c FROM memberships`

    // Attempt to sign in with GitHub using the same email.
    await expect(
      provisionUser('shared@company.com', 'Alice GitHub', null, 'github', 'gh-alice'),
    ).rejects.toThrow('Email collision: account was created with google')

    // Snapshot counts after failed attempt.
    const [userCountAfter] = await client<{ c: string }[]>`SELECT count(*) as c FROM users`
    const [orgCountAfter] = await client<{ c: string }[]>`SELECT count(*) as c FROM orgs`
    const [membershipCountAfter] = await client<{ c: string }[]>`SELECT count(*) as c FROM memberships`

    expect(userCountAfter.c).toBe(userCountBefore.c)
    expect(orgCountAfter.c).toBe(orgCountBefore.c)
    expect(membershipCountAfter.c).toBe(membershipCountBefore.c)

    // Ensure the Google user's record was not overwritten or reassigned.
    const [googleUser] = await client<
      { provider: string; provider_account_id: string }[]
    >`SELECT provider, provider_account_id FROM users WHERE id = 1`
    expect(googleUser.provider).toBe('google')
    expect(googleUser.provider_account_id).toBe('goog-alice')
  })

  it('safely performs atomic conditional update on legacy Google accounts', async () => {
    // Legacy Google user with null provider and null providerAccountId.
    await client.unsafe(`
      INSERT INTO users (id, email, name, provider, provider_account_id)
      VALUES (10, 'legacy@domain.com', 'Legacy User', NULL, NULL);
      INSERT INTO orgs (id, name, slug) VALUES (10, 'Legacy Org', 'org-10');
      INSERT INTO memberships (user_id, org_id, role) VALUES (10, 10, 'owner');
    `)

    // Sign in with Google: safely populates provider and providerAccountId.
    const result = await provisionUser('legacy@domain.com', 'Legacy User Updated', null, 'google', 'goog-legacy-sub')
    expect(result.userId).toBe(10)
    expect(result.orgId).toBe(10)

    const [updatedUser] = await client<
      { provider: string; provider_account_id: string }[]
    >`SELECT provider, provider_account_id FROM users WHERE id = 10`
    expect(updatedUser.provider).toBe('google')
    expect(updatedUser.provider_account_id).toBe('goog-legacy-sub')

    // A recreated Google account retains the existing workspace.
    expect(await provisionUser('legacy@domain.com', 'Legacy User', null, 'google', 'goog-other-sub'))
      .toEqual(result)
  })

  it('preserves legacy user where provider is null but providerAccountId is already populated', async () => {
    await client.unsafe(`
      INSERT INTO users (id, email, name, provider, provider_account_id)
      VALUES (20, 'partial@domain.com', 'Partial Legacy', NULL, 'sub-20');
      INSERT INTO orgs (id, name, slug) VALUES (20, 'Partial Org', 'org-20');
      INSERT INTO memberships (user_id, org_id, role) VALUES (20, 20, 'owner');
    `)

    // Matches the existing providerAccountId 'sub-20': succeeds and assigns provider = 'google'.
    const result = await provisionUser('partial@domain.com', 'Partial User', null, 'google', 'sub-20')
    expect(result.userId).toBe(20)

    const [row] = await client<{ provider: string }[]>`SELECT provider FROM users WHERE id = 20`
    expect(row.provider).toBe('google')

    expect(await provisionUser('partial@domain.com', 'Partial User', null, 'google', 'different-sub'))
      .toEqual(result)
  })

  it('updates a returning GitHub user email when uncontested and rejects when contested', async () => {
    // Initial provisioning.
    const initial = await provisionUser('bob.initial@github.com', 'Bob', null, 'github', 'gh-bob')
    expect(initial.userId).toBe(1)

    // Bob changes email on GitHub to an uncontested email.
    const returning = await provisionUser('bob.new@github.com', 'Bob', null, 'github', 'gh-bob')
    expect(returning.userId).toBe(1)

    const [bobRow] = await client<{ email: string }[]>`SELECT email FROM users WHERE id = 1`
    expect(bobRow.email).toBe('bob.new@github.com')

    // Another user creates an account.
    await provisionUser('taken@company.com', 'Charlie', null, 'google', 'goog-charlie')

    // Bob changes email on GitHub to 'taken@company.com'.
    await expect(
      provisionUser('taken@company.com', 'Bob', null, 'github', 'gh-bob'),
    ).rejects.toThrow('Email belongs to another user account')

    // Bob's email remains the uncontested one.
    const [bobAfter] = await client<{ email: string }[]>`SELECT email FROM users WHERE id = 1`
    expect(bobAfter.email).toBe('bob.new@github.com')
  })

  it('correctly matches and preserves legacy mixed-case email on PostgreSQL', async () => {
    // Legacy user stored with uppercase/mixed-case email in PostgreSQL
    await client.unsafe(`
      INSERT INTO users (id, email, name, provider, provider_account_id)
      VALUES (30, 'LegacyMixedCase@Example.COM', 'Mixed Case User', 'google', 'goog-mixed-sub');
      INSERT INTO orgs (id, name, slug) VALUES (30, 'Mixed Org', 'org-30');
      INSERT INTO memberships (user_id, org_id, role) VALUES (30, 30, 'owner');
    `)

    // Sign in with normalized lowercase email
    const result = await provisionUser('legacymixedcase@example.com', 'Mixed User', null, 'google', 'goog-mixed-sub')
    expect(result.userId).toBe(30)
    expect(result.orgId).toBe(30)

    // Cross-provider collision against mixed-case email is rejected
    await expect(
      provisionUser('legacymixedcase@example.com', 'GitHub User', null, 'github', 'gh-user-456'),
    ).rejects.toThrow('Email collision: account was created with google')
  })

  it('safely handles concurrent insert collisions on email uniqueness across different providers', async () => {
    // Two simultaneous sign-in requests with the same email under different providers.
    const email = 'concurrent.collision@example.com'
    const results = await Promise.allSettled([
      provisionUser(email, 'Google User', null, 'google', 'goog-concurrent-1'),
      provisionUser(email, 'GitHub User', null, 'github', 'gh-concurrent-2'),
    ])

    const fulfilled = results.filter(
      (r): r is PromiseFulfilledResult<{ userId: number; orgId: number }> => r.status === 'fulfilled',
    )
    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected')

    // Exactly one provider wins, and the other is safely rejected with an email collision.
    expect(fulfilled.length).toBe(1)
    expect(rejected.length).toBe(1)
    expect(rejected[0].reason.message).toMatch(/^Email collision: account was created with /)

    // Exactly 1 user row exists for this email in PostgreSQL.
    const allUsers = await client<{ id: number; email: string }[]>`SELECT id, email FROM users WHERE email = ${email}`
    expect(allUsers.length).toBe(1)
  })

  async function seedLegacyIdentity(id: number, email: string, subject: string, role = 'owner') {
    await client`INSERT INTO users (id, email, name, provider, provider_account_id, created_at)
      VALUES (${id}, ${email}, 'Legacy owner', NULL, ${subject}, '2025-01-01T00:00:00Z')`
    await client`INSERT INTO orgs (id, name, slug) VALUES (${id}, 'Legacy workspace', ${`legacy-${id}`})`
    await client`INSERT INTO memberships (user_id, org_id, role) VALUES (${id}, ${id}, ${role})`
  }

  async function expectGoogleIdentityRefusal(subject: string, email: string) {
    const before = {
      users: await client`SELECT * FROM users ORDER BY id`,
      memberships: await client`SELECT * FROM memberships ORDER BY id`,
      orgs: await client`SELECT * FROM orgs ORDER BY id`,
    }
    const verification = await verifyAccountIdentity({ provider: 'google', providerAccountId: subject, email })
    const [provisioning] = await Promise.allSettled([
      provisionUser(email, 'Incoming owner', null, 'google', subject),
    ])
    expect(verification).toEqual({ allowed: false, redirectUrl: '/login?error=OAuthAccountNotLinked' })
    expect(provisioning.status).toBe('rejected')
    expect(await client`SELECT * FROM users ORDER BY id`).toEqual(before.users)
    expect(await client`SELECT * FROM memberships ORDER BY id`).toEqual(before.memberships)
    expect(await client`SELECT * FROM orgs ORDER BY id`).toEqual(before.orgs)
    expect(state.signupAlert).not.toHaveBeenCalled()
    expect(state.welcome).not.toHaveBeenCalled()
  }

  describe('legacy Google identity ownership', () => {
    const subject = '<shared-provider-subject>'

    it('refuses a legacy subject when the verified email belongs to another Google account', async () => {
      await seedLegacyIdentity(101, 'legacy-owner@example.com', subject, 'admin')
      await provisionUser('existing-google@example.com', 'Existing Google', null, 'google', '<other-provider-subject>')
      await expectGoogleIdentityRefusal(subject, 'existing-google@example.com')
    })

    it('refuses a legacy subject with a new email without creating another account or workspace', async () => {
      await seedLegacyIdentity(101, 'legacy-owner@example.com', subject, 'admin')
      await expectGoogleIdentityRefusal(subject, 'new-google@example.com')
    })

    it('refuses an explicit Google identity also recorded on a different legacy user', async () => {
      await provisionUser('explicit-google@example.com', 'Explicit Google', null, 'google', subject)
      await seedLegacyIdentity(101, 'legacy-owner@example.com', subject, 'admin')
      await expectGoogleIdentityRefusal(subject, 'explicit-google@example.com')
    })

    it('refuses ambiguous ownership across multiple legacy users', async () => {
      await seedLegacyIdentity(101, 'legacy-one@example.com', subject, 'owner')
      await seedLegacyIdentity(102, 'legacy-two@example.com', subject, 'admin')
      await expectGoogleIdentityRefusal(subject, 'legacy-one@example.com')
    })

    it('converts the matching legacy user while preserving their workspace and membership role', async () => {
      await seedLegacyIdentity(101, 'legacy-owner@example.com', subject, 'admin')
      const membershipsBefore = await client`SELECT * FROM memberships ORDER BY id`
      const orgsBefore = await client`SELECT * FROM orgs ORDER BY id`
      expect(await verifyAccountIdentity({ provider: 'google', providerAccountId: subject, email: 'legacy-owner@example.com' }))
        .toEqual({ allowed: true })
      expect(await provisionUser('legacy-owner@example.com', 'Legacy owner', null, 'google', subject))
        .toEqual({ userId: 101, orgId: 101 })
      const [user] = await client`SELECT id, email, name, provider, provider_account_id FROM users`
      expect(user).toEqual({ id: 101, email: 'legacy-owner@example.com', name: 'Legacy owner', provider: 'google', provider_account_id: subject })
      expect(await client`SELECT * FROM memberships ORDER BY id`).toEqual(membershipsBefore)
      expect(await client`SELECT * FROM orgs ORDER BY id`).toEqual(orgsBefore)
      expect(state.welcome).not.toHaveBeenCalled()
    })

    it('keeps GitHub isolated from a legacy Google user with the same raw subject', async () => {
      await seedLegacyIdentity(101, 'legacy-owner@example.com', subject, 'admin')
      const [legacyBefore] = await client`SELECT * FROM users WHERE id = 101`
      const membershipsBefore = await client`SELECT * FROM memberships WHERE user_id = 101`
      expect(await verifyAccountIdentity({ provider: 'github', providerAccountId: subject, email: 'github-owner@example.com' }))
        .toEqual({ allowed: true })
      const github = await provisionUser('github-owner@example.com', 'GitHub owner', null, 'github', subject)
      expect(github.userId).not.toBe(101)
      expect(github.orgId).not.toBe(101)
      const [githubUser] = await client`SELECT provider, provider_account_id FROM users WHERE id = ${github.userId}`
      expect(githubUser).toEqual({ provider: 'github', provider_account_id: subject })
      expect(await client`SELECT * FROM users WHERE id = 101`).toEqual([legacyBefore])
      expect(await client`SELECT * FROM memberships WHERE user_id = 101`).toEqual(membershipsBefore)
      expect(await client`SELECT * FROM users`).toHaveLength(2)
    })
  })

  it('relinks a recreated Google account while retaining every membership and role', async () => {
    const original = await provisionUser('recreated@example.com', 'Original', null, 'google', 'old-sub')
    await client`INSERT INTO orgs (id, name, slug) VALUES (50, 'Team', 'team')`
    await client`INSERT INTO memberships (user_id, org_id, role) VALUES (${original.userId}, 50, 'member')`
    const before = await client`SELECT * FROM memberships ORDER BY id`
    expect(await verifyAccountIdentity({ provider: 'google', providerAccountId: 'new-sub', email: 'recreated@example.com' }))
      .toEqual({ allowed: true })
    expect(await provisionUser('recreated@example.com', 'Original', null, 'google', 'new-sub')).toEqual(original)
    expect(await client`SELECT * FROM memberships ORDER BY id`).toEqual(before)
    const [user] = await client`SELECT provider_account_id FROM users WHERE id = ${original.userId}`
    expect(user.provider_account_id).toBe('new-sub')
  })

  it.each([false, true])('rejects conflicting Google subject ownership (missing email: %s)', async (missingEmail) => {
    const first = await provisionUser('first@example.com', null, null, 'google', 'first-sub')
    const second = await provisionUser('second@example.com', null, null, 'google', 'second-sub')
    if (missingEmail) await client`UPDATE users SET email = NULL WHERE id = ${second.userId}`
    const before = await client`SELECT * FROM users ORDER BY id`
    expect(await verifyAccountIdentity({ provider: 'google', providerAccountId: 'second-sub', email: 'first@example.com' }))
      .toEqual({ allowed: false, redirectUrl: '/login?error=OAuthAccountNotLinked' })
    await expect(provisionUser('first@example.com', null, null, 'google', 'second-sub'))
      .rejects.toThrow('Email belongs to another user account')
    expect(await client`SELECT * FROM users ORDER BY id`).toEqual(before)
    expect((await client`SELECT * FROM memberships WHERE user_id = ${first.userId}`)).toHaveLength(1)
  })

  it('rejects different GitHub identities using the same address', async () => {
    const original = await provisionUser('github@example.com', null, null, 'github', 'original-id')
    await expect(provisionUser('github@example.com', null, null, 'github', 'replacement-id'))
      .rejects.toThrow('Account ID mismatch')
    expect(await provisionUser('github@example.com', null, null, 'github', 'original-id')).toEqual(original)
  })

  it('rejects one of two conflicting Google relinks that observed the same stored identity', async () => {
    const original = await provisionUser('relink-race@example.com', null, null, 'google', 'original-sub')
    let release!: () => void
    let locked!: () => void
    const hold = new Promise<void>((resolve) => { release = resolve })
    const ready = new Promise<void>((resolve) => { locked = resolve })
    const blocker = client.begin(async (tx) => {
      await tx`SELECT id FROM users WHERE id = ${original.userId} FOR UPDATE`
      locked()
      await hold
    })
    await ready
    const attempts = Promise.allSettled(['replacement-a', 'replacement-b'].map((subject) =>
      provisionUser('relink-race@example.com', null, null, 'google', subject)))
    try {
      const deadline = Date.now() + 4_000
      let waiting = 0
      while (Date.now() < deadline) {
        const [activity] = await admin`SELECT count(*)::int AS count FROM pg_stat_activity
          WHERE application_name = ${schemaName} AND wait_event_type = 'Lock' AND query ILIKE 'update "users"%'
        `
        waiting = activity.count
        if (waiting === 2) break
        await new Promise((resolve) => setTimeout(resolve, 10))
      }
      expect(waiting).toBe(2)
    } finally {
      release()
      await blocker
    }
    const results = await attempts
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    const rejected = results.filter((result) => result.status === 'rejected')
    expect(rejected).toHaveLength(1)
    expect(rejected[0].reason).toHaveProperty('message', 'Account ID mismatch for existing user email')
    expect(await client`SELECT * FROM memberships WHERE user_id = ${original.userId}`).toHaveLength(1)
    const [stored] = await client`SELECT provider_account_id FROM users WHERE id = ${original.userId}`
    expect(['replacement-a', 'replacement-b']).toContain(stored.provider_account_id)
  }, 10_000)

  it.each([false, true])('rechecks a returning identity after a recreated Google sign-in commits (email changed: %s)', async (changedEmail) => {
    const original = await provisionUser('current@example.com', 'Original', null, 'google', 'original-sub')
    let release!: () => void
    let locked!: () => void
    const hold = new Promise<void>((resolve) => { release = resolve })
    const ready = new Promise<void>((resolve) => { locked = resolve })
    const recreated = db.transaction(async (tx) => {
      await tx.execute(sql`SELECT id FROM users WHERE id = ${original.userId} FOR UPDATE`)
      locked()
      await hold
      state.getDb.mockReturnValueOnce(tx)
      return provisionUser('current@example.com', 'Recreated', null, 'google', 'recreated-sub')
    })
    await ready
    const returning = Promise.allSettled([
      provisionUser(changedEmail ? 'renamed@example.com' : 'current@example.com', 'Returning', null, 'google', 'original-sub'),
    ])
    try {
      const deadline = Date.now() + 4_000
      let waiting = 0
      while (Date.now() < deadline) {
        const [activity] = await admin`SELECT count(*)::int AS count FROM pg_stat_activity
          WHERE application_name = ${schemaName} AND wait_event_type = 'Lock' AND query ILIKE 'update "users"%'
        `
        waiting = activity.count
        if (waiting === 1) break
        await new Promise((resolve) => setTimeout(resolve, 10))
      }
      expect(waiting).toBe(1)
    } finally {
      release()
    }
    expect(await recreated).toEqual(original)
    const [outcome] = await returning
    expect(outcome.status).toBe('rejected')
    if (outcome.status === 'rejected') expect(outcome.reason).toHaveProperty('message', 'Account identity changed during sign-in')
    const [stored] = await client`SELECT email, name, provider_account_id FROM users WHERE id = ${original.userId}`
    expect(stored).toEqual({ email: 'current@example.com', name: 'Recreated', provider_account_id: 'recreated-sub' })
    expect(await client`SELECT * FROM memberships WHERE user_id = ${original.userId}`).toHaveLength(1)
    expect(state.welcome).not.toHaveBeenCalled()
  }, 10_000)

  it('keeps a renamed Google user in the account they use after duplicate cleanup', async () => {
    // Before provider-scoped identities, a changed Google address created a
    // second row with the same subject, and the person kept using that row.
    await client.unsafe('DROP INDEX users_provider_provider_account_id_unique')
    try {
      await client.unsafe(`
        INSERT INTO users (id, email, name, provider, provider_account_id, created_at, last_login_at)
        VALUES (101, 'old-address@example.com', 'Oldest', 'google', 'historical-sub', '2025-01-01T00:00:00Z', '2025-01-15T00:00:00Z'),
               (102, 'renamed-address@example.com', 'Later', 'google', 'historical-sub', '2025-02-01T00:00:00Z', '2025-11-01T00:00:00Z');
        INSERT INTO orgs (id, name, slug) VALUES (101, 'Old workspace', 'historical-old'), (102, 'Later workspace', 'historical-later');
        INSERT INTO memberships (user_id, org_id, role) VALUES (101, 101, 'owner'), (102, 102, 'admin');
      `)
    } finally {
      for (const statement of fs.readFileSync('drizzle/0100_users_provider_account_unique.sql', 'utf8').split('--> statement-breakpoint')) {
        if (statement.trim()) await client.unsafe(statement)
      }
    }
    expect(await client`SELECT id, provider_account_id FROM users ORDER BY id`).toEqual([
      { id: 101, provider_account_id: null }, { id: 102, provider_account_id: 'historical-sub' },
    ])
    const membershipsBefore = await client`SELECT * FROM memberships ORDER BY id`

    // Google now sends the current address with the shared subject: the
    // person signs in to the account and workspace they have been using.
    expect(await verifyAccountIdentity({ provider: 'google', providerAccountId: 'historical-sub', email: 'renamed-address@example.com' }))
      .toEqual({ allowed: true })
    expect(await provisionUser('renamed-address@example.com', 'Later', null, 'google', 'historical-sub'))
      .toEqual({ userId: 102, orgId: 102 })

    // The subject no longer reaches the stranded row, and its address is not
    // handed to another provider or another subject's owner.
    const beforeRefusals = await client`SELECT * FROM users ORDER BY id`
    expect(await verifyAccountIdentity({ provider: 'google', providerAccountId: 'historical-sub', email: 'old-address@example.com' }))
      .toEqual({ allowed: false, redirectUrl: '/login?error=OAuthAccountNotLinked' })
    await expect(provisionUser('old-address@example.com', 'Oldest', null, 'google', 'historical-sub'))
      .rejects.toThrow('Email belongs to another user account')
    await expect(provisionUser('renamed-address@example.com', 'Later', null, 'github', 'github-sub'))
      .rejects.toThrow('Email collision: account was created with google')
    expect(await client`SELECT * FROM users ORDER BY id`).toEqual(beforeRefusals)

    // The stranded row keeps its data and is still reachable by a Google
    // identity for its own address.
    expect(await provisionUser('old-address@example.com', 'Oldest', null, 'google', 'recreated-old-sub'))
      .toEqual({ userId: 101, orgId: 101 })
    expect(await client`SELECT * FROM memberships ORDER BY id`).toEqual(membershipsBefore)
    expect(await client`SELECT id, provider_account_id FROM users ORDER BY id`).toEqual([
      { id: 101, provider_account_id: 'recreated-old-sub' }, { id: 102, provider_account_id: 'historical-sub' },
    ])
  })

  it('completes more simultaneous owner sign-ins than the ten-connection pool without duplicate mail or trials', async () => {
    const owners = await Promise.all(Array.from({ length: 15 }, (_, i) =>
      provisionUser(`owner${i}@example.com`, null, null, 'google', `owner-sub-${i}`)))
    await client`UPDATE users SET terms_accepted_at = now()`
    const results = await Promise.all(owners.flatMap((owner, i) => [0, 1].map(() =>
      provisionUser(`owner${i}@example.com`, null, null, 'google', `owner-sub-${i}`)
        .then((result) => { expect(result).toEqual(owner); return result }))))
    expect(results).toHaveLength(30)
    expect(await client`SELECT * FROM subscriptions`).toHaveLength(15)
    expect(await client`SELECT * FROM trial_claims`).toHaveLength(15)
    expect(state.signupAlert).toHaveBeenCalledTimes(15)
    expect(state.welcome).toHaveBeenCalledTimes(15)
    // These workspaces already existed: the mail says a trial started on an
    // existing workspace, never that one was created or that they signed up.
    for (const [alert] of state.signupAlert.mock.calls) expect(alert).toHaveProperty('existingWorkspaceCreatedAt')
    for (const call of state.welcome.mock.calls) expect(call[2]).toEqual({ returning: true })
    const [locks] = await client`SELECT count(*)::int AS count FROM pg_locks WHERE locktype = 'advisory' AND classid = 8455
      AND pid IN (SELECT pid FROM pg_stat_activity WHERE application_name = ${schemaName})`
    expect(locks.count).toBe(0)
  }, 20_000)

  it('sends welcome mail only after the workspace lock and trial transaction have committed', async () => {
    const owner = await provisionUser('committed@example.com', null, null, 'google', 'committed-sub')
    await client`UPDATE users SET terms_accepted_at = now()`
    let observedLocks: number | undefined
    let observedSubscriptions: number | undefined
    state.welcome.mockImplementation(async () => {
      const [locks] = await client`SELECT count(*)::int AS count FROM pg_locks WHERE locktype = 'advisory' AND classid IN (8455, 8452)
        AND pid IN (SELECT pid FROM pg_stat_activity WHERE application_name = ${schemaName})`
      observedLocks = locks.count
      observedSubscriptions = (await client`SELECT * FROM subscriptions WHERE org_id = ${owner.orgId}`).length
    })
    expect(await provisionUser('committed@example.com', null, null, 'google', 'committed-sub')).toEqual(owner)
    expect(state.welcome).toHaveBeenCalledOnce()
    expect(observedLocks).toBe(0)
    expect(observedSubscriptions).toBe(1)
  })

  it('preserves committed provisioning and retries a failed post-commit trial on the next sign-in', async () => {
    const owner = await provisionUser('retry@example.com', null, null, 'google', 'retry-sub')
    await client`UPDATE users SET terms_accepted_at = now()`
    await client.unsafe(`CREATE FUNCTION refuse_trial() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'test trial unavailable'; END $$;
      CREATE TRIGGER refuse_trial BEFORE INSERT ON subscriptions FOR EACH ROW EXECUTE FUNCTION refuse_trial();`)
    try {
      expect(await provisionUser('retry@example.com', null, null, 'google', 'retry-sub')).toEqual(owner)
      expect(await client`SELECT * FROM trial_claims`).toHaveLength(0)
      expect(await client`SELECT * FROM memberships WHERE user_id = ${owner.userId}`).toHaveLength(1)
      expect(state.welcome).not.toHaveBeenCalled()
    } finally {
      await client.unsafe('DROP TRIGGER refuse_trial ON subscriptions; DROP FUNCTION refuse_trial();')
    }
    expect(await provisionUser('retry@example.com', null, null, 'google', 'retry-sub')).toEqual(owner)
    expect(await client`SELECT * FROM trial_claims`).toHaveLength(1)
    expect(state.welcome).toHaveBeenCalledOnce()
  })

  it('does not initialize trials for members, users without terms, or workspaces with paid or trial subscriptions', async () => {
    for (const [i, status] of ['active', 'trialing', 'member', 'no-terms'].entries()) {
      const owner = await provisionUser(`excluded${i}@example.com`, null, null, 'google', `excluded-${i}`)
      if (status !== 'no-terms') await client`UPDATE users SET terms_accepted_at = now() WHERE id = ${owner.userId}`
      if (status === 'member') await client`UPDATE memberships SET role = 'member' WHERE user_id = ${owner.userId}`
      if (status === 'active' || status === 'trialing') {
        await client`INSERT INTO subscriptions (org_id, status, plan_id) VALUES (${owner.orgId}, ${status}, 'enterprise')`
      }
      expect(await provisionUser(`excluded${i}@example.com`, null, null, 'google', `excluded-${i}`)).toEqual(owner)
    }
    expect(await client`SELECT * FROM trial_claims`).toHaveLength(0)
    expect(state.welcome).not.toHaveBeenCalled()
    expect(state.signupAlert).not.toHaveBeenCalled()
  })

  it('starts no trial when workspace provisioning rolls back', async () => {
    const original = await provisionUser('rollback@example.com', null, null, 'google', 'rollback-sub')
    await client`UPDATE users SET terms_accepted_at = now()`
    await client`DELETE FROM memberships WHERE user_id = ${original.userId}`
    await client.unsafe(`CREATE FUNCTION refuse_membership() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'test membership unavailable'; END $$;
      CREATE TRIGGER refuse_membership BEFORE INSERT ON memberships FOR EACH ROW EXECUTE FUNCTION refuse_membership();`)
    try {
      await expect(provisionUser('rollback@example.com', null, null, 'google', 'rollback-sub')).rejects.toThrow()
      expect(await client`SELECT * FROM orgs`).toHaveLength(1)
      expect(await client`SELECT * FROM trial_claims`).toHaveLength(0)
      expect(state.welcome).not.toHaveBeenCalled()
    } finally {
      await client.unsafe('DROP TRIGGER refuse_membership ON memberships; DROP FUNCTION refuse_membership();')
    }
  })

  it('confirms 0100 migration is applied by the normal migration runner (runMigrations)', async () => {
    const migrationSchema = `mig_test_${randomUUID().replaceAll('-', '')}`
    await admin.unsafe(`CREATE SCHEMA ${migrationSchema}`)

    const migClient = postgres(url!, {
      prepare: false,
      onnotice: () => {},
      connection: {
        search_path: `${migrationSchema},pg_catalog`,
        application_name: migrationSchema,
      },
    })
    const migDb = drizzle(migClient)

    try {
      // Pre-create users table in migration schema so 0100 can apply
      const createTableInMig = async (table: any, name: string) => {
        const columns = Object.values(getTableColumns(table)).map((c: any) =>
          c.name === 'id' ? 'id serial primary key' : `"${c.name}" ${c.getSQLType()}`
        )
        await migClient.unsafe(`CREATE TABLE ${name} (${columns.join(', ')})`)
      }
      await createTableInMig(users, 'users')
      await migClient.unsafe(`ALTER TABLE users ADD CONSTRAINT users_email_unique UNIQUE (email)`)
      await createTableInMig(orgs, 'orgs')
      await createTableInMig(memberships, 'memberships')
      await createTableInMig(integrations, 'integrations')
      await createTableInMig(discordGuilds, 'discord_guilds')
      await migClient.unsafe(`
        CREATE TABLE IF NOT EXISTS invitations (id serial primary key, org_id integer, accepted_at timestamptz);
        CREATE TABLE IF NOT EXISTS tickets (id serial primary key, org_id integer);
        CREATE TABLE IF NOT EXISTS notifications (id serial primary key, org_id integer);
        CREATE TABLE IF NOT EXISTS kb_sync_jobs (id serial primary key, status text);
      `)

      // Pre-seed the other migrations so runMigrations executes only 0100.
      await migClient.unsafe(`
        CREATE TABLE IF NOT EXISTS __custom_migrations (
          filename TEXT PRIMARY KEY,
          applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
        );
      `)
      const migrationsDir = path.resolve(process.cwd(), 'drizzle')
      const files = fs.readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort()
      for (const f of files) {
        if (f !== '0100_users_provider_account_unique.sql') {
          await migClient.unsafe(`INSERT INTO __custom_migrations (filename) VALUES ('${f}') ON CONFLICT DO NOTHING;`)
        }
      }

      // Run the normal application migration runner with migDb
      state.getDb.mockReturnValue(migDb)
      await runMigrations()

      // Verify 0100 is recorded in __custom_migrations
      const [rec] = await migClient<{ filename: string }[]>`
        SELECT filename FROM __custom_migrations WHERE filename = '0100_users_provider_account_unique.sql'
      `
      expect(rec).toBeDefined()
      expect(rec.filename).toBe('0100_users_provider_account_unique.sql')

      // Verify the unique index actually exists in PostgreSQL catalog
      const [idx] = await migClient<{ indexname: string }[]>`
        SELECT indexname FROM pg_indexes
        WHERE schemaname = ${migrationSchema} AND tablename = 'users' AND indexname = 'users_provider_provider_account_id_unique'
      `
      expect(idx).toBeDefined()
      expect(idx.indexname).toBe('users_provider_provider_account_id_unique')
    } finally {
      state.getDb.mockReturnValue(db)
      try {
        await admin.unsafe(`DROP SCHEMA IF EXISTS ${migrationSchema} CASCADE`)
      } finally {
        await migClient.end({ timeout: 5 })
      }
    }
  })
})
