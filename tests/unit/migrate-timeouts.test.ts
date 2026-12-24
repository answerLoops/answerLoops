import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PgDialect } from 'drizzle-orm/pg-core'
import type { SQL } from 'drizzle-orm'

/**
 * Every migration file runs in its own transaction. These tests drive the real
 * runner against a fake drizzle client that logs each statement per
 * transaction, and check that the lock and statement timeouts are set inside
 * that transaction, after the advisory lock and before the file's statements.
 */

const dialect = new PgDialect()

const LOCK_TIMEOUT = "SET LOCAL lock_timeout = '5s'"
const STATEMENT_TIMEOUT = "SET LOCAL statement_timeout = '10min'"

class FakeServer {
  applied = new Set<string>()
  log: string[] = []
  /** Makes the unlocked read of applied files return nothing. */
  staleRead = false
  connect() {
    return new FakeDb(this)
  }
}

let txSeq = 0

class FakeTx {
  constructor(private server: FakeServer, public id: number) {}

  async execute(query: SQL) {
    const { sql: text, params } = dialect.sqlToQuery(query)
    const t = text.trim()
    this.server.log.push(`tx${this.id}: ${t.split('\n')[0]}`)
    if (/pg_advisory_xact_lock/.test(t)) return [{}]
    if (/SELECT 1 FROM __custom_migrations WHERE filename/.test(t)) {
      return this.server.applied.has(params[0] as string) ? [{ '?column?': 1 }] : []
    }
    if (/INSERT INTO __custom_migrations/.test(t)) {
      this.server.applied.add(params[0] as string)
    }
    return []
  }
}

class FakeDb {
  constructor(private server: FakeServer) {}

  async execute(query: SQL) {
    const { sql: text } = dialect.sqlToQuery(query)
    const t = text.trim()
    if (/^SELECT filename FROM __custom_migrations/.test(t)) {
      if (this.server.staleRead) return []
      return [...this.server.applied].map((filename) => ({ filename }))
    }
    return []
  }

  async transaction<T>(fn: (tx: FakeTx) => Promise<T>): Promise<T> {
    const tx = new FakeTx(this.server, ++txSeq)
    this.server.log.push(`tx${tx.id}: BEGIN`)
    const result = await fn(tx)
    this.server.log.push(`tx${tx.id}: COMMIT`)
    return result
  }
}

const h = vi.hoisted(() => ({ server: null as unknown as { connect: () => unknown } }))
vi.mock('@/lib/db/drizzle', () => ({ getDb: () => h.server.connect() }))

let server: FakeServer
let dir: string

function writeMigrations(files: Record<string, string[]>) {
  fs.mkdirSync(path.join(dir, 'drizzle'), { recursive: true })
  for (const [name, statements] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, 'drizzle', name), statements.join('\n--> statement-breakpoint\n'))
  }
}

/** The statements one transaction ran, in order, without the tx prefix. */
function entriesFor(marker: string): string[] {
  const line = server.log.find((l) => l.includes(marker))
  if (!line) return []
  const tx = line.split(': ')[0]
  return server.log.filter((l) => l.startsWith(`${tx}: `)).map((l) => l.slice(tx.length + 2))
}

beforeEach(() => {
  server = new FakeServer()
  h.server = server
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'migrate-timeouts-'))
  vi.spyOn(process, 'cwd').mockReturnValue(dir)
  vi.spyOn(console, 'log').mockImplementation(() => {})
})

afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(dir, { recursive: true, force: true })
})

const run = async () => (await import('@/lib/db/migrate')).runMigrations()

describe('runMigrations: per-file timeouts', () => {
  it('sets both timeouts inside the file transaction, after the lock and before its first statement', async () => {
    writeMigrations({ '0120_a.sql': ['CREATE TABLE a (id int);', 'CREATE TABLE b (id int);'] })
    await run()

    const entries = entriesFor('CREATE TABLE a')
    const lock = entries.findIndex((e) => /pg_advisory_xact_lock/.test(e))
    const lockTimeout = entries.indexOf(LOCK_TIMEOUT)
    const statementTimeout = entries.indexOf(STATEMENT_TIMEOUT)
    const first = entries.indexOf('CREATE TABLE a (id int);')

    expect(entries[0]).toBe('BEGIN')
    expect(lock).toBeGreaterThan(-1)
    expect(lockTimeout).toBeGreaterThan(lock)
    expect(statementTimeout).toBeGreaterThan(lockTimeout)
    expect(first).toBeGreaterThan(statementTimeout)
    // Each is set once per file, not once per statement.
    expect(entries.filter((e) => e === LOCK_TIMEOUT)).toHaveLength(1)
    expect(entries.filter((e) => e === STATEMENT_TIMEOUT)).toHaveLength(1)
  })

  it('sets the timeouts in the transaction of every pending file from 0111 on', async () => {
    writeMigrations({ '0111_a.sql': ['CREATE TABLE a (id int);'], '0120_b.sql': ['CREATE TABLE b (id int);'] })
    await run()

    for (const marker of ['CREATE TABLE a', 'CREATE TABLE b']) {
      const entries = entriesFor(marker)
      expect(entries).toContain(LOCK_TIMEOUT)
      expect(entries).toContain(STATEMENT_TIMEOUT)
    }
  })

  it('gives files from before 0111 no statement time limit, as the runner always did', async () => {
    // An install upgrading from an older version can still have these pending,
    // and some of them (0043 backfills every embedding and builds a vector
    // index) can run for a long time on a large knowledge base.
    writeMigrations({
      '0043_old.sql': ['CREATE TABLE old_a (id int);'],
      '0110_old.sql': ['CREATE TABLE old_b (id int);'],
      '0111_new.sql': ['CREATE TABLE new_a (id int);'],
    })
    await run()

    for (const marker of ['CREATE TABLE old_a', 'CREATE TABLE old_b']) {
      const entries = entriesFor(marker)
      expect(entries).toContain(LOCK_TIMEOUT)
      expect(entries.some((e) => /statement_timeout/.test(e))).toBe(false)
    }
    expect(entriesFor('CREATE TABLE new_a')).toContain(STATEMENT_TIMEOUT)
  })

  it('names a migration file that exists as the first one with a statement time limit', async () => {
    const { FIRST_TIME_LIMITED_MIGRATION } = await import('@/lib/db/migrate')
    const real = fs.readdirSync(path.join(__dirname, '../../drizzle')).filter((f) => f.endsWith('.sql')).sort()
    expect(real).toContain(FIRST_TIME_LIMITED_MIGRATION)
    // The file just before it is the last one that ran with no limit from the runner.
    expect(real[real.indexOf(FIRST_TIME_LIMITED_MIGRATION) - 1]).toBe('0110_kb_auto_sync_last_checked.sql')
  })

  it('does not set either timeout for a file recorded by the time the lock is held', async () => {
    writeMigrations({ '0001_a.sql': ['CREATE TABLE a (id int);'] })
    // The runner's unlocked read sees 0001 as pending; under the lock it is
    // already recorded, as if another process had just applied it.
    server.applied.add('0001_a.sql')
    server.staleRead = true
    await run()

    expect(server.log.some((l) => l.includes('SELECT 1 FROM __custom_migrations WHERE filename'))).toBe(true)
    expect(server.log.some((l) => l.includes('SET LOCAL'))).toBe(false)
    expect(server.log.some((l) => l.includes('CREATE TABLE a'))).toBe(false)
  })
})
