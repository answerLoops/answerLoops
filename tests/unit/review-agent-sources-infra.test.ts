import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

/**
 * The review queue's source check widened to take Discord /ask ('discord') and
 * the Agent API / MCP generate_answer tool ('agent_api'): the migration that
 * replaces the constraint, its place in the run order, and that the TypeScript
 * `ReviewSource` union allows exactly what the database allows. File-system
 * assertions only; no database needed.
 */

const root = process.cwd()
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8')
const FILE = '0107_review_item_agent_sources.sql'
const SOURCES = ['ticket', 'widget', 'discord', 'agent_api']

const sql = read(`drizzle/${FILE}`)
const executable = sql
  .split('\n')
  .filter((line) => !line.trim().startsWith('--'))
  .join('\n')
  .trim()
const statements = sql
  .split('--> statement-breakpoint')
  .map((part) =>
    part
      .split('\n')
      .filter((line) => !line.trim().startsWith('--'))
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim()
  )
  .filter(Boolean)

function allowedSources(text: string): string[] {
  const m = text.match(/CHECK \(source IN \(([^)]*)\)\)/)
  expect(m).not.toBeNull()
  return [...m![1].matchAll(/'([^']+)'/g)].map((x) => x[1])
}

describe('migration 0107', () => {
  it('is two statements split by a statement breakpoint: drop, then add', () => {
    expect(statements).toHaveLength(2)
    expect(executable.match(/;/g)).toHaveLength(2)
  })

  it('drops the old check only if it exists, so applying it twice is harmless', () => {
    expect(statements[0]).toBe('ALTER TABLE kb_review_items DROP CONSTRAINT IF EXISTS kb_review_items_source_check;')
  })

  it('re-adds the check under the same name on kb_review_items', () => {
    expect(statements[1]).toMatch(/^ALTER TABLE kb_review_items ADD CONSTRAINT kb_review_items_source_check CHECK \(source IN \(/)
  })

  it('allows exactly ticket, widget, discord and agent_api', () => {
    expect(allowedSources(statements[1])).toEqual(SOURCES)
  })

  it('changes nothing else: no data rewrites, no other tables', () => {
    expect(executable).not.toMatch(/\b(DELETE|UPDATE|TRUNCATE|RENAME|CREATE|INSERT)\b/i)
    expect(executable).not.toMatch(/DROP (TABLE|COLUMN)/i)
    for (const s of statements) expect(s).toMatch(/^ALTER TABLE kb_review_items /)
  })
})

describe('migration ordering', () => {
  // The runner applies every drizzle/*.sql file sorted by name.
  const files = fs.readdirSync(path.join(root, 'drizzle')).filter((f) => f.endsWith('.sql')).sort()

  it('comes right after the review context migration', () => {
    expect(files.indexOf(FILE)).toBe(files.indexOf('0106_review_context.sql') + 1)
  })

  it('has a unique 0107 prefix, so the sort order is deterministic', () => {
    expect(files.filter((f) => f.startsWith('0107_'))).toEqual([FILE])
  })

  it('runs after the migration that creates the review table and its original source check', () => {
    const creator = files.find((f) => /CREATE TABLE (IF NOT EXISTS )?"?kb_review_items"?/i.test(read(`drizzle/${f}`)))
    expect(creator).toBeDefined()
    expect(files.indexOf(FILE)).toBeGreaterThan(files.indexOf(creator!))
  })

  it('is the latest migration to set the source check, so its list is the one in force', () => {
    const setters = files.filter((f) => /kb_review_items_source_check|CHECK \(source IN/.test(read(`drizzle/${f}`)))
    expect(setters[setters.length - 1]).toBe(FILE)
  })
})

describe('TypeScript parity', () => {
  it('the ReviewSource union lists the same sources the check allows', () => {
    const queries = read('lib/db/queries/kb-review.ts')
    const m = queries.match(/export type ReviewSource = ([^\n]+)/)
    expect(m).not.toBeNull()
    const union = [...m![1].matchAll(/'([^']+)'/g)].map((x) => x[1])
    expect([...union].sort()).toEqual([...SOURCES].sort())
  })

  it('the schema keeps source as a required text column', async () => {
    const { kbReviewItems } = await import('@/lib/db/schema')
    expect(kbReviewItems.source.name).toBe('source')
    expect(kbReviewItems.source.notNull).toBe(true)
  })
})
