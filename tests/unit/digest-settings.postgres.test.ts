import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { getTableColumns } from 'drizzle-orm'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { memberships, orgs } from '@/lib/db/schema'

/**
 * Daily email schedule and recipient columns (drizzle/0104) against a real
 * PostgreSQL: a new workspace gets the default schedule and starts counting
 * from its creation, the schedule CHECKs refuse values the app never writes,
 * a new membership is neither approved nor opted out, and the migration can
 * be applied twice.
 */

const migrationName = '0104_daily_digest_settings.sql'
const migrationPath = path.resolve('drizzle', migrationName)
const migrationSql = fs.existsSync(migrationPath) ? fs.readFileSync(migrationPath, 'utf8') : ''
const statements = (sql: string) => sql.split('--> statement-breakpoint').filter((part) => part.trim())
const url = process.env.TEST_ACTIVITY_DATABASE_URL
const schema = `digest_settings_${randomUUID().replaceAll('-', '')}`

/** Column names the migration adds to a table with ALTER TABLE ... ADD COLUMN. */
function addedColumns(table: string): string[] {
  const re = new RegExp(`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS ([a-z_]+) `, 'g')
  return [...migrationSql.matchAll(re)].map((m) => m[1])
}

describe('daily digest settings migration', () => {
  it('is selected by the PostgreSQL CI job', () => {
    expect(import.meta.url).toMatch(/\.postgres\.test\.ts$/)
    expect(fs.readFileSync('.github/workflows/ci.yml', 'utf8')).toContain('tests/unit/*.postgres.test.ts')
  })

  it('is the only 0104 migration', () => {
    const migrations = fs.readdirSync(path.resolve('drizzle')).filter((f) => f.startsWith('0104_'))
    expect(migrations).toEqual([migrationName])
  })

  it('adds the columns under the names the schema uses', () => {
    const o = getTableColumns(orgs)
    const m = getTableColumns(memberships)
    expect(addedColumns('orgs')).toEqual([
      o.digestTimeZone.name,
      o.digestHour.name,
      o.digestDays.name,
      o.digestSince.name,
    ])
    expect(addedColumns('memberships')).toEqual([m.digestApproved.name, m.digestOptedOut.name])
  })

  it('declares the defaults and checks the schema expects', () => {
    expect(migrationSql).toContain("digest_time_zone TEXT NOT NULL DEFAULT 'America/New_York'")
    expect(migrationSql).toContain('digest_hour INTEGER NOT NULL DEFAULT 9')
    expect(migrationSql).toContain("digest_days TEXT NOT NULL DEFAULT 'every_day'")
    expect(migrationSql).toContain('digest_since TIMESTAMPTZ NOT NULL DEFAULT now()')
    expect(migrationSql).toContain('digest_approved BOOLEAN NOT NULL DEFAULT FALSE')
    expect(migrationSql).toContain('digest_opted_out BOOLEAN NOT NULL DEFAULT FALSE')
    expect(migrationSql).toContain('CHECK (digest_hour BETWEEN 0 AND 23)')
    expect(migrationSql).toContain("CHECK (digest_days IN ('every_day', 'weekdays'))")
  })
})

describe.skipIf(!url)('daily digest settings on PostgreSQL', () => {
  let admin: postgres.Sql
  let client: postgres.Sql

  beforeAll(async () => {
    admin = postgres(url!, { max: 1, onnotice: () => {} })
    await admin`CREATE SCHEMA ${admin(schema)}`
    client = postgres(url!, {
      prepare: false,
      max: 1,
      onnotice: () => {},
      connection: { search_path: `${schema},public,pg_catalog`, statement_timeout: 8_000 },
    })
    // The two tables the migration alters, cut down to their keys.
    await client.unsafe(`
      CREATE TABLE orgs (id SERIAL PRIMARY KEY, name TEXT NOT NULL);
      CREATE TABLE users (id SERIAL PRIMARY KEY, email TEXT UNIQUE);
      CREATE TABLE memberships (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id),
        org_id INTEGER NOT NULL REFERENCES orgs(id),
        role TEXT NOT NULL DEFAULT 'owner'
      );
    `)
    for (const statement of statements(migrationSql)) {
      await client.unsafe(statement)
    }
  })

  afterAll(async () => {
    if (admin) await admin`DROP SCHEMA IF EXISTS ${admin(schema)} CASCADE`
    await client?.end()
    await admin?.end()
  })

  it('gives a new workspace the default schedule, counting from its creation', async () => {
    const [row] = await client<
      { digest_time_zone: string; digest_hour: number; digest_days: string; digest_since: Date; now: Date }[]
    >`
      INSERT INTO orgs (name) VALUES ('Acme')
      RETURNING digest_time_zone, digest_hour, digest_days, digest_since, clock_timestamp() AS now
    `
    expect(row.digest_time_zone).toBe('America/New_York')
    expect(row.digest_hour).toBe(9)
    expect(row.digest_days).toBe('every_day')
    expect(Math.abs(row.now.getTime() - row.digest_since.getTime())).toBeLessThan(5_000)
    expect(Math.abs(Date.now() - row.digest_since.getTime())).toBeLessThan(5_000)
  })

  it.each([
    ['digest_hour', 24],
    ['digest_hour', -1],
    ['digest_days', 'monthly'],
  ] as const)('refuses %s = %s', async (column, value) => {
    await expect(
      client.unsafe(`INSERT INTO orgs (name, ${column}) VALUES ('Bad', $1)`, [value])
    ).rejects.toMatchObject({ code: '23514' })
  })

  it('accepts the edges of the hour range and both day options', async () => {
    await client`INSERT INTO orgs (name, digest_hour, digest_days) VALUES ('Early', 0, 'weekdays')`
    await client`INSERT INTO orgs (name, digest_hour, digest_days) VALUES ('Late', 23, 'every_day')`
  })

  it('starts a new membership neither approved nor opted out', async () => {
    const [org] = await client<{ id: number }[]>`INSERT INTO orgs (name) VALUES ('Members') RETURNING id`
    const [user] = await client<{ id: number }[]>`INSERT INTO users (email) VALUES ('member@example.com') RETURNING id`
    const [row] = await client<{ digest_approved: boolean; digest_opted_out: boolean }[]>`
      INSERT INTO memberships (user_id, org_id, role) VALUES (${user.id}, ${org.id}, 'member')
      RETURNING digest_approved, digest_opted_out
    `
    expect(row).toEqual({ digest_approved: false, digest_opted_out: false })
  })

  it('can be applied a second time', async () => {
    for (const statement of statements(migrationSql)) {
      await client.unsafe(statement)
    }
    const checks = await client<{ conname: string }[]>`
      SELECT conname FROM pg_constraint
      WHERE conrelid = 'orgs'::regclass AND contype = 'c'
      ORDER BY conname
    `
    expect(checks.map((c) => c.conname)).toEqual(['orgs_digest_days_check', 'orgs_digest_hour_check'])
  })
})
