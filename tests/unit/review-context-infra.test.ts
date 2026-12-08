import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

/**
 * The column that keeps a reviewer's notes on a review item: its migration, the
 * matching schema declaration, and that the migration runner picks the file up
 * in order. File-system assertions only; no database needed. Query, route and
 * purge behavior are covered in kb-review-queries and kb-review-route.
 */

const root = process.cwd()
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8')
const FILE = '0106_review_context.sql'

describe('migration 0106', () => {
  const sql = read(`drizzle/${FILE}`)
  const executable = sql
    .split('\n')
    .filter((line) => !line.trim().startsWith('--'))
    .join('\n')
    .trim()

  it('adds context to kb_review_items only if it is missing, so applying it twice is harmless', () => {
    expect(executable).toMatch(/^ALTER TABLE kb_review_items ADD COLUMN IF NOT EXISTS context TEXT;$/)
  })

  it('leaves the column nullable with no default, so existing rows are untouched', () => {
    expect(executable).not.toMatch(/NOT NULL/i)
    expect(executable).not.toMatch(/DEFAULT/i)
  })

  it('is a single statement and changes nothing else', () => {
    expect(executable.match(/;/g)).toHaveLength(1)
    expect(sql).not.toContain('--> statement-breakpoint')
    expect(executable).not.toMatch(/\b(DROP|DELETE|UPDATE|TRUNCATE|RENAME|CREATE)\b/i)
  })
})

describe('migration ordering', () => {
  // The runner applies every drizzle/*.sql file sorted by name.
  const files = fs.readdirSync(path.join(root, 'drizzle')).filter((f) => f.endsWith('.sql')).sort()

  it('comes right after the daily digest runs migration', () => {
    expect(files.indexOf(FILE)).toBe(files.indexOf('0105_daily_digest_runs.sql') + 1)
  })

  it('has a unique 0106 prefix, so the sort order is deterministic', () => {
    expect(files.filter((f) => f.startsWith('0106_'))).toEqual([FILE])
  })

  it('runs after the migration that creates the review table', () => {
    const creator = files.find((f) => /CREATE TABLE (IF NOT EXISTS )?"?kb_review_items"?/i.test(read(`drizzle/${f}`)))
    expect(creator).toBeDefined()
    expect(files.indexOf(FILE)).toBeGreaterThan(files.indexOf(creator!))
  })
})

describe('schema parity', () => {
  const schema = read('lib/db/schema.ts')
  const start = schema.indexOf("pgTable(\n  'kb_review_items'")
  const block = schema.slice(start, schema.indexOf('\nexport const ', start))

  it('declares context on kbReviewItems as a nullable text column', () => {
    expect(start).toBeGreaterThan(-1)
    expect(block).toMatch(/context: text\('context'\),/)
    expect(block).not.toMatch(/context: text\('context'\)\.(notNull|default)/)
  })

  it('exposes it through the table object under the migrated column name', async () => {
    const { kbReviewItems } = await import('@/lib/db/schema')
    expect(kbReviewItems.context.name).toBe('context')
    expect(kbReviewItems.context.notNull).toBe(false)
    expect(kbReviewItems.context.hasDefault).toBe(false)
  })
})
