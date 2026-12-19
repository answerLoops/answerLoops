import { randomUUID } from 'node:crypto'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { runMigrations } from '@/lib/db/migrate'

const state = vi.hoisted(() => ({ getDb: vi.fn() }))
vi.mock('@/lib/db/drizzle', () => ({ getDb: state.getDb }))

const url = process.env.TEST_ACTIVITY_DATABASE_URL
// A database of its own: the real migration files run here, and they name the
// public schema.
const database = `migrate_locks_${randomUUID().replaceAll('-', '')}`

const TRIGGERS = [
  'trg_config_changed',
  'trg_config_changed_discord_guilds',
  'trg_data_changed_notifications',
  'trg_data_changed_tickets',
  'trg_invite_accepted',
  'trg_kb_sync_job_queued_insert',
  'trg_kb_sync_job_queued_update',
  'trg_member_joined',
]

describe.skipIf(!url)('startup migrations against a serving app on PostgreSQL', () => {
  let admin: postgres.Sql
  let runner: postgres.Sql
  let app: postgres.Sql

  const connect = (options: postgres.Options<Record<string, never>> = {}) => {
    const target = new URL(url!)
    target.pathname = `/${database}`
    return postgres(target.toString(), { onnotice: () => {}, ...options })
  }

  const installed = async () =>
    app<{ tgname: string; tgenabled: string; oid: number }[]>`
      SELECT tgname, tgenabled, oid::int AS oid FROM pg_trigger
      WHERE tgname = ANY(${TRIGGERS}) ORDER BY tgname
    `

  beforeAll(async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    admin = postgres(url!, { max: 1, onnotice: () => {} })
    await admin.unsafe(`CREATE DATABASE ${database}`)
    runner = connect({ connection: { lock_timeout: 3_000 } })
    app = connect()
    state.getDb.mockReturnValue(drizzle(runner))
    await runMigrations()
  }, 120_000)

  afterAll(async () => {
    vi.restoreAllMocks()
    await Promise.all([runner?.end({ timeout: 5 }), app?.end({ timeout: 5 })])
    try {
      await admin?.unsafe(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`)
    } finally {
      await admin?.end({ timeout: 5 })
    }
  })

  it('installs every trigger on a new database', async () => {
    expect((await installed()).map((t) => t.tgname)).toEqual(TRIGGERS)
  })

  it('starts again while another connection is writing to the triggered tables', async () => {
    const before = await installed()

    await app.begin(async (tx) => {
      // The lock an INSERT, UPDATE or DELETE holds until its transaction ends.
      await tx`LOCK TABLE integrations, discord_guilds, memberships, invitations,
        tickets, notifications, kb_sync_jobs IN ROW EXCLUSIVE MODE`
      // Fails on lock_timeout if the runner asks for a conflicting lock.
      await runMigrations()
    })

    // Same rows: nothing was dropped and recreated.
    expect(await installed()).toEqual(before)
  }, 30_000)

  it('reinstalls a trigger that is missing, disabled or defined differently', async () => {
    const before = await installed()
    await app`DROP TRIGGER trg_member_joined ON memberships`
    await app`ALTER TABLE tickets DISABLE TRIGGER trg_data_changed_tickets`
    await app`COMMENT ON TRIGGER trg_invite_accepted ON invitations IS 'definition:older'`

    await runMigrations()

    const after = await installed()
    expect(after.map((t) => t.tgname)).toEqual(TRIGGERS)
    expect(after.every((t) => t.tgenabled === 'O')).toBe(true)
    const recreated = after.filter((t) => before.find((b) => b.tgname === t.tgname)?.oid !== t.oid)
    expect(recreated.map((t) => t.tgname)).toEqual([
      'trg_data_changed_tickets',
      'trg_invite_accepted',
      'trg_member_joined',
    ])
  }, 30_000)
})
