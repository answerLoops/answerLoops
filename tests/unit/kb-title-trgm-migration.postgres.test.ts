import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ensureTrigramExtension } from './helpers/pg-vector'

/**
 * Migration 0115 adds a trigram index on article titles.
 * Runs against a real PostgreSQL in its own schema with a cut-down table.
 */

const migrationSql = fs.readFileSync(path.resolve('drizzle', '0115_kb_question_trgm.sql'), 'utf8')
const statements = (sql: string) => sql.split('--> statement-breakpoint').filter((part) => part.trim())
const url = process.env.TEST_ACTIVITY_DATABASE_URL
const schema = `kbtrgm_${randomUUID().replaceAll('-', '')}`

describe('article title trigram migration file', () => {
  it('has the extension statement then the index statement', () => {
    const parts = statements(migrationSql)
    expect(parts).toHaveLength(3)
    expect(parts[0]).toContain("SET LOCAL statement_timeout = '2h'")
    expect(parts[1]).toContain('CREATE EXTENSION IF NOT EXISTS pg_trgm')
    expect(parts[2]).toContain('CREATE INDEX IF NOT EXISTS idx_kb_articles_question_trgm')
  })
})

describe.skipIf(!url)('article title trigram index on PostgreSQL', () => {
  let admin: postgres.Sql
  let client: postgres.Sql

  const apply = async () => {
    for (const statement of statements(migrationSql)) await client.unsafe(statement)
  }

  beforeAll(async () => {
    admin = postgres(url!, { max: 1, onnotice: () => {} })
    await ensureTrigramExtension(admin)
    await admin`CREATE SCHEMA ${admin(schema)}`
    client = postgres(url!, {
      max: 1,
      prepare: false,
      onnotice: () => {},
      connection: { search_path: `${schema},public,pg_catalog`, statement_timeout: 8_000 },
    })
    await client`CREATE TABLE kb_articles (id serial primary key, question text not null)`
  })

  afterAll(async () => {
    await client?.end()
    if (admin) {
      await admin`DROP SCHEMA IF EXISTS ${admin(schema)} CASCADE`
      await admin.end()
    }
  })

  it('can be applied twice and leaves the trigram index in place', async () => {
    await apply()
    await apply()
    const rows = await client<{ indexdef: string }[]>`
      SELECT indexdef FROM pg_indexes WHERE schemaname = ${schema} AND indexname = 'idx_kb_articles_question_trgm'`
    expect(rows).toHaveLength(1)
    expect(rows[0].indexdef).toMatch(/gin/i)
    expect(rows[0].indexdef).toContain('gin_trgm_ops')
  })
})
