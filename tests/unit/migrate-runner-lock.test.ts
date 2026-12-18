import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PgDialect } from 'drizzle-orm/pg-core'
import type { SQL } from 'drizzle-orm'

/**
 * lib/db/migrate.ts runs at every app start (instrumentation.ts), so several
 * processes can run it against one database at the same moment. These tests
 * drive the real runner against an in-memory fake of the drizzle client that
 * models the parts of Postgres the runner depends on:
 *
 * - transactions: writes become visible to other connections only on COMMIT,
 *   and are discarded on ROLLBACK;
 * - an aborted transaction refuses every statement until it rolls back to a
 *   savepoint (Postgres error 25P02);
 * - pg_advisory_xact_lock blocks until the holder's transaction ends;
 * - __custom_migrations.filename is a primary key (duplicate insert = 23505).
 */

const dialect = new PgDialect()
const TRIGGERS = 8

type Effect = { kind: 'stmt'; sql: string } | { kind: 'record'; file: string }

class PgError extends Error {
  constructor(public code: string, message: string) {
    super(message)
  }
}

// Drizzle wraps driver errors; the Postgres code sits on `cause`.
const wrapped = (code: string, message: string) =>
  Object.assign(new Error(`Failed query: ${message}`), { cause: new PgError(code, message) })

/** Shared database state, as every connection would see it once committed. */
class FakeServer {
  applied = new Set<string>()
  committed: string[] = []
  log: string[] = []
  /** Transaction-local settings (SET LOCAL ...), kept apart from migration statements. */
  settings: string[] = []
  lockHeld = false
  private lockQueue: (() => void)[] = []
  /** Lets a test make a given statement fail with a given error. */
  failures = new Map<string, () => Error>()
  /** Called right after the runner's unlocked read of applied files. */
  afterAppliedRead: (() => void) | null = null

  async acquireLock() {
    if (!this.lockHeld) {
      this.lockHeld = true
      return
    }
    await new Promise<void>((resolve) => this.lockQueue.push(resolve))
  }

  releaseLock() {
    const next = this.lockQueue.shift()
    if (next) next()
    else this.lockHeld = false
  }

  connect() {
    return new FakeDb(this)
  }
}

let txSeq = 0

class FakeTx {
  pending: Effect[] = []
  savepoint: number | null = null
  aborted = false
  holdsLock = false
  constructor(private server: FakeServer, private conn: string, public id: number) {}

  async execute(query: SQL) {
    const { sql: text, params } = dialect.sqlToQuery(query)
    const t = text.trim()
    this.server.log.push(`${this.conn} tx${this.id}: ${t.split('\n')[0]}`)

    if (/^ROLLBACK TO SAVEPOINT/.test(t)) {
      if (this.savepoint === null) throw new PgError('3B001', 'no such savepoint')
      this.pending.length = this.savepoint
      this.aborted = false
      return []
    }
    if (this.aborted) throw wrapped('25P02', 'current transaction is aborted')

    if (/pg_advisory_xact_lock/.test(t)) {
      await this.server.acquireLock()
      this.holdsLock = true
      return [{}]
    }
    if (/^SAVEPOINT/.test(t)) {
      this.savepoint = this.pending.length
      return []
    }
    if (/^RELEASE SAVEPOINT/.test(t)) {
      if (this.savepoint === null) throw new PgError('3B001', 'no such savepoint')
      this.savepoint = null
      return []
    }
    if (/CREATE TABLE IF NOT EXISTS __custom_migrations/.test(t)) return []
    if (/SELECT 1 FROM __custom_migrations WHERE filename/.test(t)) {
      return this.server.applied.has(params[0] as string) ? [{ '?column?': 1 }] : []
    }
    if (/INSERT INTO __custom_migrations/.test(t)) {
      const file = params[0] as string
      if (this.server.applied.has(file)) {
        this.aborted = true
        throw wrapped('23505', 'duplicate key value violates unique constraint "__custom_migrations_pkey"')
      }
      this.pending.push({ kind: 'record', file })
      return []
    }

    // Session settings are not migration statements; they end with the transaction.
    if (/^SET LOCAL /.test(t)) {
      this.server.settings.push(t)
      return []
    }

    const fail = this.server.failures.get(t)
    if (fail) {
      this.aborted = true
      throw fail()
    }
    this.pending.push({ kind: 'stmt', sql: t })
    return []
  }
}

class FakeDb {
  private conn: string
  constructor(private server: FakeServer) {
    this.conn = `conn${Math.random().toString(36).slice(2, 6)}`
  }

  async execute(query: SQL) {
    const { sql: text } = dialect.sqlToQuery(query)
    const t = text.trim()
    this.server.log.push(`${this.conn} autocommit: ${t.split('\n')[0]}`)
    if (/^SELECT filename FROM __custom_migrations/.test(t)) {
      const rows = [...this.server.applied].map((filename) => ({ filename }))
      this.server.afterAppliedRead?.()
      return rows
    }
    // Every other write must go through a locked transaction.
    this.server.committed.push(`UNLOCKED: ${t}`)
    return []
  }

  async transaction<T>(fn: (tx: FakeTx) => Promise<T>): Promise<T> {
    const tx = new FakeTx(this.server, this.conn, ++txSeq)
    this.server.log.push(`${this.conn} tx${tx.id}: BEGIN`)
    try {
      const result = await fn(tx)
      if (tx.aborted) throw new PgError('25P02', 'commit of aborted transaction')
      for (const e of tx.pending) {
        if (e.kind === 'record') this.server.applied.add(e.file)
        else this.server.committed.push(e.sql)
      }
      this.server.log.push(`${this.conn} tx${tx.id}: COMMIT`)
      return result
    } catch (err) {
      this.server.log.push(`${this.conn} tx${tx.id}: ROLLBACK`)
      throw err
    } finally {
      // An xact lock ends with its transaction, committed or not.
      if (tx.holdsLock) this.server.releaseLock()
    }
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

const migrationStatements = () =>
  server.committed.filter((s) => !/notify_|ROW LEVEL SECURITY|DO \$\$|pg_trigger|TRIGGER/.test(s))

beforeEach(() => {
  server = new FakeServer()
  h.server = server
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'migrate-lock-'))
  vi.spyOn(process, 'cwd').mockReturnValue(dir)
  vi.spyOn(console, 'log').mockImplementation(() => {})
})

afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(dir, { recursive: true, force: true })
})

const run = async () => (await import('@/lib/db/migrate')).runMigrations()

describe('runMigrations: advisory lock', () => {
  it('takes the lock as the first statement of every transaction it opens', async () => {
    writeMigrations({ '0001_a.sql': ['CREATE TABLE a (id int);'], '0002_b.sql': ['CREATE TABLE b (id int);'] })
    await run()

    const txIds = new Set(server.log.filter((l) => l.endsWith(': BEGIN')).map((l) => l.split(': ')[0]))
    // bootstrap + one per file + post-migration setup + one per trigger
    expect(txIds.size).toBe(4 + TRIGGERS)
    for (const id of txIds) {
      const entries = server.log.filter((l) => l.startsWith(`${id}: `))
      expect(entries[0]).toBe(`${id}: BEGIN`)
      expect(entries[1]).toMatch(/pg_advisory_xact_lock/)
    }
  })

  it('uses one fixed lock key', async () => {
    const { MIGRATION_LOCK_KEY } = await import('@/lib/db/migrate')
    expect(Number.isSafeInteger(MIGRATION_LOCK_KEY)).toBe(true)
    const src = fs.readFileSync(path.join(__dirname, '../../lib/db/migrate.ts'), 'utf8')
    expect(src).toContain('pg_advisory_xact_lock(${MIGRATION_LOCK_KEY}::bigint)')
  })

  it('never writes outside a locked transaction', async () => {
    writeMigrations({ '0001_a.sql': ['CREATE TABLE a (id int);'] })
    await run()
    expect(server.committed.filter((s) => s.startsWith('UNLOCKED'))).toEqual([])
    // Post-migration setup (RLS + NOTIFY triggers) ran, inside a transaction.
    expect(server.committed.some((s) => s.includes('ENABLE ROW LEVEL SECURITY'))).toBe(true)
    expect(server.committed.some((s) => s.includes('notify_kb_sync_job_queued'))).toBe(true)
  })

  it('releases the lock when a file fails, so a later run is not blocked', async () => {
    writeMigrations({ '0001_a.sql': ['CREATE TABLE a (id int);', 'BROKEN;'] })
    server.failures.set('BROKEN;', () => wrapped('42601', 'syntax error'))

    await expect(run()).rejects.toThrow(/0001_a\.sql failed/)
    expect(server.lockHeld).toBe(false)
    expect(server.log.at(-1)).toMatch(/ROLLBACK$/)

    server.failures.clear()
    await run()
    expect(server.applied.has('0001_a.sql')).toBe(true)
  })

  it('applies each file exactly once when two processes start together', async () => {
    writeMigrations({
      '0001_a.sql': ['CREATE TABLE a (id int);'],
      '0002_b.sql': ['DELETE FROM a WHERE id = 1;', 'UPDATE a SET id = id + 1;'],
      '0003_c.sql': ['INSERT INTO a VALUES (1);'],
    })

    await Promise.all([run(), run()])

    expect(migrationStatements()).toEqual([
      'CREATE TABLE a (id int);',
      'DELETE FROM a WHERE id = 1;',
      'UPDATE a SET id = id + 1;',
      'INSERT INTO a VALUES (1);',
    ])
    expect([...server.applied].sort()).toEqual(['0001_a.sql', '0002_b.sql', '0003_c.sql'])
    expect(server.lockHeld).toBe(false)
  })
})

describe('runMigrations: one transaction per file', () => {
  it('records the file in the same transaction that ran its statements', async () => {
    writeMigrations({ '0001_a.sql': ['CREATE TABLE a (id int);', 'CREATE TABLE b (id int);'] })
    await run()

    const stmtLine = server.log.find((l) => l.includes('CREATE TABLE a'))!
    const tx = stmtLine.split(': ')[0]
    const entries = server.log.filter((l) => l.startsWith(`${tx}: `)).map((l) => l.slice(tx.length + 2))
    expect(entries[0]).toBe('BEGIN')
    expect(entries).toContain('INSERT INTO __custom_migrations (filename) VALUES ($1)')
    expect(entries.at(-1)).toBe('COMMIT')
    expect(entries.indexOf('INSERT INTO __custom_migrations (filename) VALUES ($1)')).toBeGreaterThan(
      entries.indexOf('CREATE TABLE b (id int);'),
    )
  })

  it('rolls back the whole file and does not record it when a statement fails', async () => {
    writeMigrations({
      '0001_a.sql': ['CREATE TABLE a (id int);'],
      '0002_b.sql': ['DELETE FROM a;', 'BROKEN;', 'CREATE TABLE never (id int);'],
      '0003_c.sql': ['CREATE TABLE c (id int);'],
    })
    server.failures.set('BROKEN;', () => wrapped('42601', 'syntax error'))

    await expect(run()).rejects.toThrow(/\[migrate\] 0002_b\.sql failed/)

    // 0001 committed; nothing from 0002 survived (the DELETE before the
    // failure was rolled back with it); 0003 was never attempted.
    expect(migrationStatements()).toEqual(['CREATE TABLE a (id int);'])
    expect([...server.applied]).toEqual(['0001_a.sql'])
    expect(server.log.some((l) => l.includes('CREATE TABLE never'))).toBe(false)
    expect(server.log.some((l) => l.includes('CREATE TABLE c'))).toBe(false)
  })

  it('skips an already-exists statement via its savepoint and keeps applying the file', async () => {
    writeMigrations({
      '0001_a.sql': ['CREATE TABLE a (id int);', 'ALTER TABLE a ADD COLUMN x int;', 'UPDATE a SET x = 1;'],
    })
    server.failures.set('ALTER TABLE a ADD COLUMN x int;', () => wrapped('42701', 'column "x" already exists'))

    await run()

    expect(migrationStatements()).toEqual(['CREATE TABLE a (id int);', 'UPDATE a SET x = 1;'])
    expect(server.applied.has('0001_a.sql')).toBe(true)
    const tx = server.log.find((l) => l.includes('ADD COLUMN x'))!.split(': ')[0]
    const entries = server.log.filter((l) => l.startsWith(`${tx}: `)).map((l) => l.slice(tx.length + 2))
    const failed = entries.indexOf('ALTER TABLE a ADD COLUMN x int;')
    expect(entries[failed - 1]).toBe('SAVEPOINT migrate_statement')
    expect(entries[failed + 1]).toBe('ROLLBACK TO SAVEPOINT migrate_statement')
  })

  it('treats every already-exists code as skippable', async () => {
    const codes = ['42P07', '42701', '42710', '42P16', '42712']
    writeMigrations({ '0001_a.sql': codes.map((c) => `STMT_${c};`).concat('CREATE TABLE ok (id int);') })
    for (const c of codes) server.failures.set(`STMT_${c};`, () => wrapped(c, 'already exists'))

    await run()

    expect(migrationStatements()).toEqual(['CREATE TABLE ok (id int);'])
    expect(server.applied.has('0001_a.sql')).toBe(true)
  })

  it('names the cause when a file contains a statement that cannot run in a transaction', async () => {
    writeMigrations({ '0001_a.sql': ['CREATE INDEX CONCURRENTLY i ON a (id);'] })
    server.failures.set('CREATE INDEX CONCURRENTLY i ON a (id);', () =>
      wrapped('25001', 'CREATE INDEX CONCURRENTLY cannot run inside a transaction block'),
    )

    await expect(run()).rejects.toThrow(/every migration file is applied in one/)
    expect(server.applied.size).toBe(0)
  })
})

describe('runMigrations: deadlock', () => {
  const deadlock = () => wrapped('40P01', 'deadlock detected')

  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  /** Fails a statement with a deadlock the first `times` times it runs. */
  function deadlockOn(statement: string, times: number) {
    let calls = 0
    server.failures.set(statement, () => deadlock())
    const get = server.failures.get.bind(server.failures)
    server.failures.get = (key) => (key === statement && ++calls > times ? undefined : get(key))
    return () => calls
  }

  it('runs the whole file again and applies it once', async () => {
    writeMigrations({ '0001_a.sql': ['DELETE FROM a;', 'ALTER TABLE a ADD COLUMN x int;'] })
    const calls = deadlockOn('ALTER TABLE a ADD COLUMN x int;', 2)

    await run()

    expect(calls()).toBe(3)
    // The DELETE from the two cancelled attempts was rolled back with them.
    expect(migrationStatements()).toEqual(['DELETE FROM a;', 'ALTER TABLE a ADD COLUMN x int;'])
    expect(server.applied.has('0001_a.sql')).toBe(true)
    expect(server.lockHeld).toBe(false)
  })

  it('gives up after five attempts and leaves the file unapplied', async () => {
    writeMigrations({ '0001_a.sql': ['UPDATE a SET x = 1;'] })
    const calls = deadlockOn('UPDATE a SET x = 1;', Infinity)

    await expect(run()).rejects.toThrow(/0001_a\.sql failed/)

    expect(calls()).toBe(5)
    expect(server.applied.size).toBe(0)
    expect(server.lockHeld).toBe(false)
  })

  it('does not retry any other error', async () => {
    writeMigrations({ '0001_a.sql': ['BROKEN;'] })
    let calls = 0
    server.failures.set('BROKEN;', () => {
      calls++
      return wrapped('42601', 'syntax error')
    })

    await expect(run()).rejects.toThrow(/0001_a\.sql failed/)

    expect(calls).toBe(1)
  })
})

describe('runMigrations: lock timeout', () => {
  const lockTimeout = () => wrapped('55P03', 'canceling statement due to lock timeout')

  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    // Skip the real backoff wait (1s, 2s, 4s ...) so the test runs at once.
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void) => {
      queueMicrotask(fn)
      return 0
    }) as unknown as typeof setTimeout)
  })

  /** Fails a statement with a lock timeout the first `times` times it runs. */
  function lockTimeoutOn(statement: string, times: number) {
    let calls = 0
    server.failures.set(statement, () => lockTimeout())
    const get = server.failures.get.bind(server.failures)
    server.failures.get = (key) => (key === statement && ++calls > times ? undefined : get(key))
    return () => calls
  }

  it('runs the whole file again and applies it once', async () => {
    writeMigrations({ '0001_a.sql': ['DELETE FROM a;', 'ALTER TABLE a ADD COLUMN x int;'] })
    const calls = lockTimeoutOn('ALTER TABLE a ADD COLUMN x int;', 3)

    await run()

    expect(calls()).toBe(4)
    // The DELETE from the cancelled attempts was rolled back with them.
    expect(migrationStatements()).toEqual(['DELETE FROM a;', 'ALTER TABLE a ADD COLUMN x int;'])
    expect(server.applied.has('0001_a.sql')).toBe(true)
    expect(server.lockHeld).toBe(false)
  })

  it('gives up after ten attempts, names the file, and leaves it unapplied', async () => {
    writeMigrations({ '0001_a.sql': ['UPDATE a SET x = 1;'] })
    const calls = lockTimeoutOn('UPDATE a SET x = 1;', Infinity)

    await expect(run()).rejects.toThrow(/0001_a\.sql: gave up after 10 attempts/)

    expect(calls()).toBe(10)
    expect(server.applied.size).toBe(0)
    expect(server.lockHeld).toBe(false)
  })
})

describe('runMigrations: already-applied files', () => {
  it('skips files already recorded without opening a transaction for them', async () => {
    writeMigrations({ '0001_a.sql': ['CREATE TABLE a (id int);'], '0002_b.sql': ['CREATE TABLE b (id int);'] })
    server.applied.add('0001_a.sql')

    await run()

    expect(migrationStatements()).toEqual(['CREATE TABLE b (id int);'])
    expect(server.log.some((l) => l.includes('CREATE TABLE a'))).toBe(false)
    // bootstrap + 0002 + post-migration setup + one per trigger
    expect(server.log.filter((l) => l.endsWith(': BEGIN'))).toHaveLength(3 + TRIGGERS)
  })

  it('skips a file another process applied while this one waited on the lock', async () => {
    writeMigrations({ '0001_a.sql': ['DELETE FROM a;'] })
    // This process reads the applied list (0001 pending), then "another
    // process" takes the lock, applies 0001 and releases it.
    let lockTaken!: Promise<void>
    server.afterAppliedRead = () => {
      lockTaken = server.acquireLock()
    }
    const pending = run()
    await new Promise((r) => setTimeout(r, 10))
    await lockTaken
    server.applied.add('0001_a.sql')
    server.releaseLock()
    await pending

    expect(migrationStatements()).toEqual([])
    // It did wait for the lock and re-check, rather than never trying.
    expect(server.log.some((l) => l.includes('SELECT 1 FROM __custom_migrations WHERE filename'))).toBe(true)
  })
})

describe('drizzle/*.sql: every file can be applied inside a transaction', () => {
  const migrationsDir = path.join(__dirname, '../../drizzle')
  const files = fs.readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort()

  // Strip line comments, string literals and dollar-quoted bodies (PL/pgSQL
  // BEGIN/END blocks are not transaction control).
  const code = (s: string) =>
    s
      .replace(/\$([a-z_]*)\$[\s\S]*?\$\1\$/gi, '$$$$')
      .split('\n')
      .map((l) => l.replace(/--.*$/, ''))
      .join('\n')
      .replace(/'(?:[^']|'')*'/g, "''")

  it.each(files)('%s', (file) => {
    const body = code(fs.readFileSync(path.join(migrationsDir, file), 'utf8'))
    expect(body).not.toMatch(/\bCONCURRENTLY\b/i)
    expect(body).not.toMatch(/\bVACUUM\b/i)
    expect(body).not.toMatch(/\bALTER\s+TYPE\b[^;]*\bADD\s+VALUE\b/i)
    expect(body).not.toMatch(/\bALTER\s+SYSTEM\b|\b(CREATE|DROP)\s+DATABASE\b|\b(CREATE|DROP)\s+TABLESPACE\b/i)
    // Transaction control would end the runner's per-file transaction early.
    expect(body).not.toMatch(/(^|;)\s*(BEGIN|START\s+TRANSACTION|COMMIT|ROLLBACK|END)\s*(TRANSACTION|WORK)?\s*;/i)
  })
})
