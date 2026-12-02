import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { runMigrations } from '@/lib/db/migrate'

const state = vi.hoisted(() => ({ getDb: vi.fn() }))
vi.mock('@/lib/db/drizzle', () => state)

const migrationName = '0100_users_provider_account_unique.sql'
const migrations = fs.readdirSync(path.resolve('drizzle')).filter((file) => file.endsWith('.sql')).sort()
const migrationSql = fs.readFileSync(path.resolve('drizzle', migrationName), 'utf8')
const url = process.env.TEST_ACTIVITY_DATABASE_URL

describe('Provider identity migration ordering and schema agreement', () => {
  it('is selected by the PostgreSQL CI job', () => {
    expect(import.meta.url).toMatch(/\.postgres\.test\.ts$/)
    expect(fs.readFileSync('.github/workflows/ci.yml', 'utf8')).toContain('tests/unit/*.postgres.test.ts')
  })
  it('keeps 0100 after the upstream bubble-side migration without reusing its number', () => {
    expect(migrations.indexOf(migrationName)).toBe(migrations.indexOf('0099_widget_bubble_side.sql') + 1)
    expect(migrations.filter((file) => file.startsWith('0100_'))).toEqual([migrationName])
    expect(migrations.filter((file) => file.endsWith('_users_provider_account_unique.sql'))).toEqual([migrationName])
  })

  it('retains the same nullable provider-scoped unique index declared by the application', () => {
    const schema = fs.readFileSync(path.resolve('lib/db/schema.ts'), 'utf8')
    expect(migrationSql).toContain('CREATE UNIQUE INDEX IF NOT EXISTS users_provider_provider_account_id_unique')
    expect(migrationSql).toContain('ON users (provider, provider_account_id)')
    expect(migrationSql).toContain('WHERE provider IS NOT NULL AND provider_account_id IS NOT NULL')
    expect(schema).toContain("uniqueIndex('users_provider_provider_account_id_unique')")
    expect(schema).toContain('.on(t.provider, t.providerAccountId)')
    expect(schema).toContain("providerAccountId: text('provider_account_id')")
  })
})

// The runner also manages public-schema triggers and policies; use a disposable
// TEST_ACTIVITY_DATABASE_URL, as for the provisioning PostgreSQL suite.
describe.skipIf(!url)('Provider identity migration on PostgreSQL', () => {
  let admin: postgres.Sql
  let client: postgres.Sql
  let schemaName: string

  beforeAll(() => {
    admin = postgres(url!, { max: 1, onnotice: () => {}, connect_timeout: 5 })
  })

  beforeEach(async () => {
    schemaName = `identity_migration_${randomUUID().replaceAll('-', '')}`
    await admin.unsafe(`CREATE SCHEMA ${schemaName}`)
    client = postgres(url!, {
      max: 1,
      prepare: false,
      onnotice: () => {},
      connect_timeout: 5,
      connection: {
        search_path: `${schemaName},pg_catalog`,
        statement_timeout: 5_000,
        lock_timeout: 3_000,
      },
    })
    await client.unsafe(`
      CREATE TABLE users (
        id integer PRIMARY KEY,
        email text UNIQUE,
        provider text,
        provider_account_id text,
        created_at text NOT NULL DEFAULT now(),
        last_login_at timestamptz,
        name text,
        image text,
        terms_version text,
        marketing_opt_in boolean NOT NULL DEFAULT false
      );
      CREATE TABLE orgs (id integer PRIMARY KEY, name text NOT NULL);
      CREATE TABLE memberships (
        user_id integer REFERENCES users(id),
        org_id integer REFERENCES orgs(id),
        role text NOT NULL,
        PRIMARY KEY (user_id, org_id)
      );
    `)
  })

  afterEach(async () => {
    await client?.end({ timeout: 5 })
    if (schemaName) await admin.unsafe(`DROP SCHEMA IF EXISTS ${schemaName} CASCADE`)
    state.getDb.mockReset()
  })

  afterAll(async () => {
    await admin?.end({ timeout: 5 })
  })

  async function applyMigration() {
    for (const statement of migrationSql.split('--> statement-breakpoint').filter((part) => part.trim())) {
      await client.unsafe(statement)
    }
  }

  async function seedUser(id: number, subject: string | null, options: {
    provider?: string | null
    createdAt?: string
    lastLoginAt?: string | null
  } = {}) {
    const provider = options.provider === undefined ? 'google' : options.provider
    const createdAt = options.createdAt ?? '2026-01-01T00:00:00Z'
    const lastLoginAt = options.lastLoginAt ?? null
    await client`
      INSERT INTO users (id, email, provider, provider_account_id, created_at, last_login_at, name, image, terms_version, marketing_opt_in)
      VALUES (${id}, ${`person${id}@example.com`}, ${provider}, ${subject}, ${createdAt}, ${lastLoginAt},
        ${`Person ${id}`}, ${`https://example.com/avatar/${id}`}, 'terms-version', true)
    `
  }

  async function identities() {
    return client<{ id: number; provider_account_id: string | null }[]>`
      SELECT id, provider_account_id FROM users ORDER BY id
    `
  }

  it('installs on an empty users table and accepts the first identity', async () => {
    await applyMigration()
    await seedUser(1, 'subject-one')
    expect(await identities()).toEqual([{ id: 1, provider_account_id: 'subject-one' }])
  })

  it('leaves clean historical rows unchanged', async () => {
    await seedUser(1, 'subject-one')
    await seedUser(2, 'subject-two')
    const before = await client`SELECT * FROM users ORDER BY id`
    await applyMigration()
    expect(await client`SELECT * FROM users ORDER BY id`).toEqual(before)
  })

  it('keeps a duplicated identity on the row its owner signed in to most recently', async () => {
    // Row 2 is the newer row, but the person last signed in to row 1.
    await seedUser(1, 'shared-subject', { createdAt: '2026-01-01T00:00:00Z', lastLoginAt: '2026-11-01T00:00:00Z' })
    await seedUser(2, 'shared-subject', { createdAt: '2026-02-01T00:00:00Z', lastLoginAt: '2026-03-01T00:00:00Z' })
    await applyMigration()
    expect(await identities()).toEqual([
      { id: 1, provider_account_id: 'shared-subject' },
      { id: 2, provider_account_id: null },
    ])
  })

  it('prefers a row with a recorded sign-in over one without', async () => {
    await seedUser(1, 'shared-subject', { createdAt: '2026-01-01T00:00:00Z', lastLoginAt: '2026-01-02T00:00:00Z' })
    await seedUser(2, 'shared-subject', { createdAt: '2026-02-01T00:00:00Z', lastLoginAt: null })
    await applyMigration()
    expect(await identities()).toEqual([
      { id: 1, provider_account_id: 'shared-subject' },
      { id: 2, provider_account_id: null },
    ])
  })

  it('falls back to the newest row rather than the highest id when no sign-in is recorded', async () => {
    await seedUser(1, 'shared-subject', { createdAt: '2026-02-01T00:00:00Z' })
    await seedUser(2, 'shared-subject', { createdAt: '2026-01-01T00:00:00Z' })
    await applyMigration()
    expect(await identities()).toEqual([
      { id: 1, provider_account_id: 'shared-subject' },
      { id: 2, provider_account_id: null },
    ])
  })

  it('clears every later duplicate in multiple independent provider identity groups', async () => {
    await seedUser(1, 'google-group')
    await seedUser(2, 'google-group')
    await seedUser(3, 'google-group')
    await seedUser(4, 'github-group', { provider: 'github' })
    await seedUser(5, 'github-group', { provider: 'github' })
    await seedUser(6, 'other-google-group')
    await seedUser(7, 'other-google-group')
    await applyMigration()
    expect(await identities()).toEqual([
      { id: 1, provider_account_id: null },
      { id: 2, provider_account_id: null },
      { id: 3, provider_account_id: 'google-group' },
      { id: 4, provider_account_id: null },
      { id: 5, provider_account_id: 'github-group' },
      { id: 6, provider_account_id: null },
      { id: 7, provider_account_id: 'other-google-group' },
    ])
  })

  it('uses user id to break ties between equivalent timestamps including different offsets', async () => {
    await seedUser(1, 'same-instant', { createdAt: '2026-01-01T01:00:00+01:00' })
    await seedUser(2, 'same-instant', { createdAt: '2026-01-01T00:00:00Z' })
    await seedUser(3, 'same-instant', { createdAt: '2026-01-01T00:00:00Z' })
    await applyMigration()
    expect(await identities()).toEqual([
      { id: 1, provider_account_id: null },
      { id: 2, provider_account_id: null },
      { id: 3, provider_account_id: 'same-instant' },
    ])
  })

  it('preserves null identities, legacy null providers, and subjects shared by different providers', async () => {
    await seedUser(1, null)
    await seedUser(2, null)
    await seedUser(3, 'shared-subject')
    await seedUser(4, 'shared-subject', { provider: 'github' })
    await seedUser(5, 'legacy-subject', { provider: null })
    await seedUser(6, 'legacy-subject', { provider: null })
    const before = await client`SELECT * FROM users ORDER BY id`
    await applyMigration()
    expect(await client`SELECT * FROM users ORDER BY id`).toEqual(before)
  })

  it('preserves user metadata, organizations, memberships and roles while clearing only duplicate subjects', async () => {
    await seedUser(1, 'shared-subject')
    await seedUser(2, 'shared-subject')
    await client.unsafe(`
      INSERT INTO orgs (id, name) VALUES (1, 'First workspace'), (2, 'Second workspace');
      INSERT INTO memberships (user_id, org_id, role) VALUES (1, 1, 'owner'), (2, 1, 'member'), (2, 2, 'owner');
    `)
    const usersBefore = await client`SELECT * FROM users ORDER BY id`
    const orgsBefore = await client`SELECT * FROM orgs ORDER BY id`
    const membershipsBefore = await client`SELECT * FROM memberships ORDER BY user_id, org_id`
    await applyMigration()
    expect(await client`SELECT * FROM users ORDER BY id`).toEqual(
      usersBefore.map((user) => ({ ...user, provider_account_id: user.id === 1 ? null : user.provider_account_id })),
    )
    expect(await client`SELECT * FROM orgs ORDER BY id`).toEqual(orgsBefore)
    expect(await client`SELECT * FROM memberships ORDER BY user_id, org_id`).toEqual(membershipsBefore)
  })

  it('enforces provider-scoped uniqueness after cleanup and can be safely reapplied', async () => {
    await seedUser(1, 'shared-subject')
    await seedUser(2, 'shared-subject')
    await applyMigration()
    const after = await identities()
    await applyMigration()
    expect(await identities()).toEqual(after)
    await expect(seedUser(3, 'shared-subject')).rejects.toMatchObject({ code: '23505' })
    await seedUser(4, 'shared-subject', { provider: 'github' })
    await seedUser(5, null)
    await seedUser(6, null)
    await expect(client`UPDATE users SET provider_account_id = 'shared-subject' WHERE id = 1`)
      .rejects.toMatchObject({ code: '23505' })
  })

  it('keeps concurrent writers waiting until duplicate cleanup and index installation commit', async () => {
    await seedUser(1, 'shared-subject')
    await seedUser(2, 'shared-subject')
    await client.unsafe(`
      CREATE FUNCTION pause_identity_cleanup() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        PERFORM pg_advisory_xact_lock(7450098, hashtext('${schemaName}'));
        RETURN NEW;
      END $$;
      CREATE TRIGGER pause_identity_cleanup BEFORE UPDATE ON users
        FOR EACH ROW EXECUTE FUNCTION pause_identity_cleanup();
    `)
    const writer = postgres(url!, {
      max: 1,
      prepare: false,
      onnotice: () => {},
      connect_timeout: 5,
      connection: {
        search_path: `${schemaName},pg_catalog`,
        application_name: `${schemaName}_writer`,
        statement_timeout: 5_000,
        lock_timeout: 3_000,
      },
    })
    await admin`SELECT pg_advisory_lock(7450098, hashtext(${schemaName}))`
    const migration = client.begin(async (tx) => {
      for (const statement of migrationSql.split('--> statement-breakpoint').filter((part) => part.trim())) {
        await tx.unsafe(statement)
      }
    }).then(() => ({ status: 'fulfilled' as const }), (reason: unknown) => ({ status: 'rejected' as const, reason }))
    let writing: Promise<PromiseSettledResult<unknown>> | undefined
    let writerSettled = false
    let writerBlocked = false
    try {
      await vi.waitFor(async () => {
        const [lock] = await admin`
          SELECT count(*)::int AS count FROM pg_locks
          WHERE locktype = 'advisory' AND classid = 7450098
            AND objid = (hashtext(${schemaName})::bigint & 4294967295) AND NOT granted
        `
        expect(lock.count).toBe(1)
      }, { timeout: 1_500, interval: 10 })
      writing = writer`
        INSERT INTO users (id, email, provider, provider_account_id)
        VALUES (3, 'person3@example.com', 'google', 'shared-subject')
      `.then(
        (value) => { writerSettled = true; return { status: 'fulfilled' as const, value } },
        (reason: unknown) => { writerSettled = true; return { status: 'rejected' as const, reason } },
      )
      await vi.waitFor(async () => {
        const [lock] = await admin`
          SELECT count(*)::int AS count FROM pg_locks l
          JOIN pg_stat_activity a ON a.pid = l.pid
          WHERE a.application_name = ${`${schemaName}_writer`}
            AND l.locktype = 'relation' AND l.mode = 'RowExclusiveLock' AND NOT l.granted
        `
        writerBlocked = lock.count === 1
        expect(writerBlocked || writerSettled).toBe(true)
      }, { timeout: 1_500, interval: 10 })
    } finally {
      try {
        await admin`SELECT pg_advisory_unlock(7450098, hashtext(${schemaName}))`
      } finally {
        try {
          await Promise.all([migration, writing])
        } finally {
          await writer.end({ timeout: 5 })
        }
      }
    }
    expect(writerBlocked).toBe(true)
    expect(await migration).toEqual({ status: 'fulfilled' })
    expect(await writing).toMatchObject({ status: 'rejected', reason: { code: '23505' } })
    expect(await identities()).toEqual([
      { id: 1, provider_account_id: null },
      { id: 2, provider_account_id: 'shared-subject' },
    ])
  }, 15_000)

  it('upgrades historical duplicates through the application runner and skips its recorded migration on restart', async () => {
    await seedUser(1, 'shared-subject')
    await seedUser(2, 'shared-subject')
    await client.unsafe(`
      CREATE TABLE integrations (id integer PRIMARY KEY);
      CREATE TABLE discord_guilds (id integer PRIMARY KEY);
      CREATE TABLE invitations (id integer PRIMARY KEY, org_id integer, accepted_at timestamptz);
      CREATE TABLE tickets (id integer PRIMARY KEY, org_id integer);
      CREATE TABLE notifications (id integer PRIMARY KEY, org_id integer);
      CREATE TABLE kb_sync_jobs (id integer PRIMARY KEY, status text);
      CREATE TABLE __custom_migrations (filename text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now());
    `)
    for (const filename of migrations.filter((file) => file !== migrationName)) {
      await client`INSERT INTO __custom_migrations (filename) VALUES (${filename})`
    }
    state.getDb.mockReturnValue(drizzle(client))
    await runMigrations()
    expect(await identities()).toEqual([
      { id: 1, provider_account_id: null },
      { id: 2, provider_account_id: 'shared-subject' },
    ])
    expect(await client`SELECT filename FROM __custom_migrations WHERE filename = ${migrationName}`)
      .toEqual([{ filename: migrationName }])
    await runMigrations()
    await expect(seedUser(3, 'shared-subject')).rejects.toMatchObject({ code: '23505' })
    expect(await client`SELECT filename FROM __custom_migrations WHERE filename = ${migrationName}`)
      .toHaveLength(1)
  }, 15_000)
})

describe.skipIf(!url)('Fresh database installation through the migration runner', () => {
  const databaseName = `identity_fresh_${randomUUID().replaceAll('-', '')}`
  let admin: postgres.Sql
  let client: postgres.Sql
  let created = false

  beforeAll(async () => {
    admin = postgres(url!, { max: 1, onnotice: () => {}, connect_timeout: 5 })
    const [role] = await admin`SELECT rolsuper OR rolcreatedb AS can_create_database FROM pg_roles WHERE rolname = current_user`
    expect(role.can_create_database, 'Fresh migration testing requires CREATEDB or a superuser role on disposable PostgreSQL').toBe(true)
    await admin.unsafe(`CREATE DATABASE ${databaseName}`)
    created = true
    const freshUrl = new URL(url!)
    freshUrl.pathname = `/${databaseName}`
    client = postgres(freshUrl.toString(), {
      max: 1,
      prepare: false,
      onnotice: () => {},
      connect_timeout: 5,
      connection: { statement_timeout: 10_000, lock_timeout: 5_000 },
    })
    state.getDb.mockReturnValue(drizzle(client))
  })

  afterAll(async () => {
    await client?.end({ timeout: 5 })
    if (created) await admin.unsafe(`DROP DATABASE ${databaseName}`)
    await admin?.end({ timeout: 5 })
    state.getDb.mockReset()
  })

  it('applies the complete migration history and enforces provider identity uniqueness', async () => {
    await runMigrations()
    expect(await client`SELECT filename FROM __custom_migrations ORDER BY filename`)
      .toEqual(migrations.map((filename) => ({ filename })))
    await client`
      INSERT INTO users (email, provider, provider_account_id)
      VALUES ('first@example.com', 'google', 'fresh-subject')
    `
    await expect(client`
      INSERT INTO users (email, provider, provider_account_id)
      VALUES ('second@example.com', 'google', 'fresh-subject')
    `).rejects.toMatchObject({ code: '23505' })
    await client`
      INSERT INTO users (email, provider, provider_account_id)
      VALUES ('github@example.com', 'github', 'fresh-subject')
    `
  }, 30_000)
})
