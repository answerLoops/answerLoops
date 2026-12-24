import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PgDialect } from 'drizzle-orm/pg-core'
import type { SQL } from 'drizzle-orm'

/**
 * The runner reinstalls a trigger only when the hash stored as its comment
 * differs from the one for the definition in lib/db/migrate.ts. So the hash has
 * to be derived from that definition: if it were not, an edited trigger would
 * never reach a database that already has the old one.
 * migrate-startup-locks.postgres.test.ts fakes a change by editing the stored
 * comment, which cannot tell what the hash is made of.
 */

const state = vi.hoisted(() => ({ getDb: vi.fn() }))
vi.mock('@/lib/db/drizzle', () => ({ getDb: state.getDb }))

const dialect = new PgDialect()
let transactions: { sql: string; params: unknown[] }[][]
let dir: string

beforeEach(() => {
  transactions = []
  state.getDb.mockReturnValue({
    execute: async () => [],
    // Every query returns no rows, so every trigger looks missing.
    transaction: async (fn: (tx: { execute: (q: SQL) => Promise<unknown[]> }) => Promise<unknown>) => {
      const statements: { sql: string; params: unknown[] }[] = []
      transactions.push(statements)
      return fn({
        execute: async (query) => {
          statements.push(dialect.sqlToQuery(query))
          return []
        },
      })
    },
  })
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'migrate-fingerprint-'))
  fs.mkdirSync(path.join(dir, 'drizzle'))
  vi.spyOn(process, 'cwd').mockReturnValue(dir)
  vi.spyOn(console, 'log').mockImplementation(() => {})
})

afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('runMigrations: trigger fingerprint', () => {
  it('records and looks up a hash of the definition it installs', async () => {
    const { runMigrations } = await import('@/lib/db/migrate')
    await runMigrations()

    const installs = transactions.filter((tx) => tx.some((s) => /CREATE TRIGGER/.test(s.sql)))
    expect(installs).toHaveLength(8)
    for (const tx of installs) {
      const ddl = tx.find((s) => /CREATE TRIGGER/.test(s.sql))!.sql
      const fingerprint = `definition:${createHash('sha256').update(ddl.replace(/\s+/g, ' ').trim()).digest('hex')}`
      const [, name, table] = /COMMENT ON TRIGGER (\w+) ON (\w+)/.exec(tx.at(-1)!.sql)!

      expect(ddl).toContain(`CREATE TRIGGER ${name}\n`)
      expect(tx.at(-1)!.sql).toBe(`COMMENT ON TRIGGER ${name} ON ${table} IS '${fingerprint}'`)
      // The lookup that decides whether to skip asks for the same value.
      const lookup = tx.find((s) => /FROM pg_trigger/.test(s.sql))!
      expect(lookup.params).toEqual([table, name, fingerprint])
    }
  })
})
