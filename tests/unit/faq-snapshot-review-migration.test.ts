import { describe, it, expect } from 'vitest'
import fs from 'fs'
import path from 'path'

// drizzle/0093_faq_snapshot_review.sql makes a generated FAQ a draft until an
// owner or admin publishes it. These assertions pin the parts that keep
// existing workspaces serving their FAQ after the migration runs, keep the
// migration safe to re-run, and keep lib/db/schema.ts in step with the SQL.

const ROOT = process.cwd()
const MIGRATION = 'drizzle/0093_faq_snapshot_review.sql'
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf-8')

// Comments stripped, so assertions only look at executable SQL.
const stripComments = (s: string) =>
  s
    .split('\n')
    .filter((line) => !/^\s*--(?!> statement-breakpoint)/.test(line))
    .join('\n')

// Mirrors lib/db/migrate.ts: split on the breakpoint marker, run each piece.
const statements = () =>
  stripComments(read(MIGRATION))
    .split('--> statement-breakpoint')
    .map((s) => s.trim())
    .filter(Boolean)

describe(MIGRATION, () => {
  it('exists and is non-empty', () => {
    expect(fs.existsSync(path.join(ROOT, MIGRATION))).toBe(true)
    expect(stripComments(read(MIGRATION)).trim().length).toBeGreaterThan(0)
  })

  // Later migrations come after this one, so only its own place is pinned:
  // straight after the 0092 migration, with its number unused by any other file.
  it('runs right after the 0092 migration and its number is not reused', () => {
    const files = fs.readdirSync(path.join(ROOT, 'drizzle')).filter((f) => f.endsWith('.sql')).sort()
    const index = files.indexOf(path.basename(MIGRATION))
    expect(index).toBeGreaterThan(0)
    expect(files[index - 1].startsWith('0092_')).toBe(true)
    // No other migration shares the 0093 prefix.
    expect(files.filter((f) => f.startsWith('0093_'))).toEqual([path.basename(MIGRATION)])
  })

  it('separates statements with breakpoint markers so each runs on its own', () => {
    const stmts = statements()
    expect(stmts.length).toBe(6)
    // Each piece holds exactly one statement (one terminating semicolon).
    for (const s of stmts) {
      expect(s.match(/;/g)?.length ?? 0).toBe(1)
      expect(s.endsWith(';')).toBe(true)
    }
  })

  it('adds status with a published default before switching the default to draft', () => {
    const stmts = statements()
    const addIdx = stmts.findIndex((s) =>
      /ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'published'/i.test(s)
    )
    const setDraftIdx = stmts.findIndex((s) =>
      /ALTER TABLE faq_snapshots ALTER COLUMN status SET DEFAULT 'draft'/i.test(s)
    )
    expect(addIdx).toBeGreaterThan(-1)
    expect(setDraftIdx).toBeGreaterThan(-1)
    // Existing rows were already being served, so they must be filled as
    // published; only rows inserted afterwards default to draft.
    expect(addIdx).toBeLessThan(setDraftIdx)
    // The column is never added with a draft default.
    expect(stmts[addIdx]).not.toMatch(/status TEXT NOT NULL DEFAULT 'draft'/i)
  })

  it('adds published_at and published_by, with published_by cleared when the user is deleted', () => {
    const sql = stripComments(read(MIGRATION))
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS published_at TEXT\s*,/i)
    expect(sql).not.toMatch(/published_at TEXT NOT NULL/i)
    expect(sql).toMatch(
      /ADD COLUMN IF NOT EXISTS published_by INTEGER REFERENCES users\(id\) ON DELETE SET NULL/i
    )
  })

  it('limits status to exactly draft and published', () => {
    const sql = stripComments(read(MIGRATION))
    const m = sql.match(/ADD CONSTRAINT faq_snapshots_status_check CHECK \(status IN \(([^)]*)\)\)/i)
    expect(m).not.toBeNull()
    const values = m![1].split(',').map((v) => v.trim())
    expect(values.sort()).toEqual(["'draft'", "'published'"])
  })

  it('allows at most one draft per workspace through a partial unique index', () => {
    const sql = stripComments(read(MIGRATION))
    expect(sql).toMatch(
      /CREATE UNIQUE INDEX IF NOT EXISTS uniq_faq_snapshots_org_draft ON faq_snapshots \(org_id\) WHERE status = 'draft'\s*;/i
    )
    expect(sql).toMatch(/CREATE INDEX IF NOT EXISTS idx_faq_snapshots_org_status ON faq_snapshots \(org_id, status\)/i)
  })

  it('is safe to re-run: every statement is guarded', () => {
    const stmts = statements()
    const dropIdx = stmts.findIndex((s) => /DROP CONSTRAINT IF EXISTS faq_snapshots_status_check/i.test(s))
    const addConstraintIdx = stmts.findIndex((s) => /ADD CONSTRAINT faq_snapshots_status_check/i.test(s))
    expect(dropIdx).toBeGreaterThan(-1)
    expect(dropIdx).toBeLessThan(addConstraintIdx)

    for (const s of stmts) {
      if (/ADD COLUMN/i.test(s)) {
        const adds = s.match(/ADD COLUMN/gi)!.length
        const guarded = s.match(/ADD COLUMN IF NOT EXISTS/gi)?.length ?? 0
        expect(guarded).toBe(adds)
      }
      if (/CREATE (UNIQUE )?INDEX/i.test(s)) expect(s).toMatch(/INDEX IF NOT EXISTS/i)
      if (/DROP /i.test(s)) expect(s).toMatch(/IF EXISTS/i)
      // ADD CONSTRAINT has no IF NOT EXISTS in Postgres; it is preceded by the
      // drop asserted above. SET DEFAULT is naturally repeatable.
    }
  })
})

describe('lib/db/schema.ts — faqSnapshots review columns', () => {
  const tableBody = () => {
    const src = read('lib/db/schema.ts')
    const start = src.indexOf("export const faqSnapshots = pgTable('faq_snapshots'")
    expect(start).toBeGreaterThan(-1)
    const end = src.indexOf('\n])', start)
    expect(end).toBeGreaterThan(start)
    return src.slice(start, end)
  }

  it('declares status (not null, draft default), published_at and published_by', () => {
    const body = tableBody()
    expect(body).toMatch(/status:\s*text\('status'\)\.notNull\(\)\.default\('draft'\)/)
    const publishedAt = body.split('\n').find((l) => /publishedAt:/.test(l))!
    expect(publishedAt).toMatch(/text\('published_at'\)/)
    expect(publishedAt).not.toMatch(/\.notNull\(\)/)
    expect(body).toMatch(
      /publishedBy:\s*integer\('published_by'\)\.references\(\(\)\s*=>\s*users\.id,\s*\{\s*onDelete:\s*'set null'\s*\}\)/
    )
  })

  it('declares uniq_faq_snapshots_org_draft on org_id with the draft-only where clause', () => {
    expect(tableBody()).toMatch(
      /uniqueIndex\('uniq_faq_snapshots_org_draft'\)\.on\(t\.orgId\)\.where\(sql`status = 'draft'`\)/
    )
  })
})
