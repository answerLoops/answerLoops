import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { runMigrations } from '@/lib/db/migrate'
import { createOwnDatabase, type OwnDatabase } from './helpers/pg-own-database'

const state = vi.hoisted(() => ({ getDb: vi.fn() }))
vi.mock('@/lib/db/drizzle', () => ({ getDb: state.getDb }))

const url = process.env.TEST_ACTIVITY_DATABASE_URL
// A database of its own: the real migration files run here, and they name the
// public schema.
const database = `migrate_limit_${randomUUID().replaceAll('-', '')}`

// Each probe records the statement time limit its own file's transaction runs
// under. The old probe sorts among the files from before 0111, such as 0043's
// embedding backfill and vector index build, which an install upgrading from an
// older version can still have pending.
const probe = (label: string) => [
  'CREATE TABLE IF NOT EXISTS migrate_limit_probe (label text PRIMARY KEY, statement_timeout text NOT NULL);',
  `INSERT INTO migrate_limit_probe VALUES ('${label}', current_setting('statement_timeout'));`,
].join('\n--> statement-breakpoint\n')

describe.skipIf(!url)('the statement time limit each migration file runs under, on PostgreSQL', () => {
  let own: OwnDatabase
  let runner: postgres.Sql
  let dir: string

  beforeAll(async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'migrate-limit-'))
    const target = path.join(dir, 'drizzle')
    fs.mkdirSync(target)
    const source = path.resolve('drizzle')
    for (const file of fs.readdirSync(source).filter((f) => f.endsWith('.sql'))) {
      fs.copyFileSync(path.join(source, file), path.join(target, file))
    }
    fs.writeFileSync(path.join(target, '0043_zz_limit_probe.sql'), probe('old'))
    fs.writeFileSync(path.join(target, '9999_zz_limit_probe.sql'), probe('new'))
    vi.spyOn(process, 'cwd').mockReturnValue(dir)

    own = await createOwnDatabase(url!, database)
    runner = postgres(own.url, { onnotice: () => {} })
    state.getDb.mockReturnValue(drizzle(runner))
    await runMigrations()
  }, 120_000)

  afterAll(async () => {
    vi.restoreAllMocks()
    try {
      await runner?.end({ timeout: 5 })
    } finally {
      await own?.drop()
      if (dir) fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('leaves a file from before 0111 with no limit from the runner, and caps a newer one at 10 minutes', async () => {
    const rows = await runner<{ label: string; statement_timeout: string }[]>`
      SELECT label, statement_timeout FROM migrate_limit_probe ORDER BY label
    `
    expect(rows).toEqual([
      { label: 'new', statement_timeout: '10min' },
      // The database's own default, which the runner leaves alone.
      { label: 'old', statement_timeout: '0' },
    ])
  })
})
