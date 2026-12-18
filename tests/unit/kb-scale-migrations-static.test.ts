import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { getTableConfig } from 'drizzle-orm/pg-core'
import { kbArticles, kbOrgArticleCounts } from '@/lib/db/schema'

/**
 * Static checks on the knowledge base scale migrations (0111-0118). The runner
 * applies each file inside one transaction, so a statement that cannot run in a
 * transaction fails startup, and a destructive statement would lose data on an
 * existing install. Real-database behaviour is covered by the *.postgres tests.
 */

const dir = path.resolve('drizzle')
const files = fs.readdirSync(dir).filter((f) => /^011[1-8]_.*\.sql$/.test(f)).sort()
const read = (prefix: string) => {
  const name = files.find((f) => f.startsWith(prefix))
  if (!name) throw new Error(`migration ${prefix} is missing`)
  return fs.readFileSync(path.join(dir, name), 'utf8')
}
// Comments can mention any word; only the statements themselves are checked.
const code = (sqlText: string) => sqlText.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n')

describe('knowledge base scale migrations', () => {
  it('ships exactly the eight files 0111 to 0118, each non-empty', () => {
    expect(files.map((f) => f.slice(0, 4))).toEqual(['0111', '0112', '0113', '0114', '0115', '0116', '0117', '0118'])
    for (const f of files) expect(code(fs.readFileSync(path.join(dir, f), 'utf8')).trim().length).toBeGreaterThan(0)
  })

  it('never builds an index concurrently, because every file runs in a transaction', () => {
    for (const f of files) expect(code(fs.readFileSync(path.join(dir, f), 'utf8')), f).not.toMatch(/CONCURRENTLY/i)
  })

  it('never drops, truncates or deletes existing data', () => {
    for (const f of files) {
      const text = code(fs.readFileSync(path.join(dir, f), 'utf8'))
      expect(text, f).not.toMatch(/DROP\s+(TABLE|COLUMN|INDEX|SCHEMA)/i)
      expect(text, f).not.toMatch(/TRUNCATE/i)
      expect(text, f).not.toMatch(/DELETE\s+FROM/i)
      expect(text, f).not.toMatch(/ALTER\s+TABLE[^;]*DROP/i)
    }
  })

  it('can be applied twice: every create is guarded or replaces in place', () => {
    for (const f of files) {
      const text = code(fs.readFileSync(path.join(dir, f), 'utf8'))
      for (const m of text.matchAll(/CREATE\s+(?:UNIQUE\s+)?(INDEX|TABLE|EXTENSION)\s+(?!IF NOT EXISTS)/gi)) {
        throw new Error(`${f} has an unguarded CREATE ${m[1]}`)
      }
      const creates = (text.match(/CREATE\s+TRIGGER/gi) ?? []).length
      const drops = (text.match(/DROP\s+TRIGGER\s+IF\s+EXISTS/gi) ?? []).length
      expect(drops, `${f} triggers are dropped before they are created`).toBe(creates)
      expect(text, f).not.toMatch(/ADD\s+COLUMN\s+(?!IF NOT EXISTS)/i)
    }
  })

  it('0111 indexes the normalised answer per organisation', () => {
    expect(read('0111')).toMatch(/idx_kb_articles_org_answer_hash ON kb_articles \(org_id, md5\(/)
  })

  it('0112 adds partial indexes on both article references that deletes follow', () => {
    const text = read('0112')
    expect(text).toMatch(/idx_kb_articles_superseded_by ON kb_articles \(superseded_by_article_id\) WHERE superseded_by_article_id IS NOT NULL/)
    expect(text).toMatch(/idx_kb_review_items_article ON kb_review_items \(article_id\) WHERE article_id IS NOT NULL/)
  })

  it('0113 adds the half precision embedding index and keeps the existing one', () => {
    const text = read('0113')
    expect(text).toMatch(/USING hnsw \(\(embedding_vec::halfvec\(1536\)\) halfvec_cosine_ops\)/)
  })

  it('0114 adds sort_at and its trigger, and builds no index', () => {
    const text = code(read('0114'))
    expect(text).toMatch(/ADD COLUMN IF NOT EXISTS sort_at timestamptz/)
    expect(text).toMatch(/BEFORE INSERT OR UPDATE OF updated_at ON kb_articles/)
    expect(text).toMatch(/kb_article_sort_at/)
    expect(text).not.toMatch(/CREATE\s+INDEX/i)
  })

  it('0117 builds the list index on sort_at', () => {
    expect(read('0117')).toMatch(/idx_kb_articles_org_sort/)
  })

  it('0118 adds the Notion page id column', () => {
    expect(code(read('0118')).trim()).toBe('ALTER TABLE kb_articles ADD COLUMN IF NOT EXISTS source_doc_id text;')
  })

  it('never builds an index in a file that also locks its table against reads', () => {
    // ALTER TABLE ... ADD COLUMN and trigger changes take ACCESS EXCLUSIVE, which
    // would then be held for the whole index build.
    for (const f of files) {
      const text = code(fs.readFileSync(path.join(dir, f), 'utf8'))
      const locksReads = /ALTER\s+TABLE|CREATE\s+TRIGGER|DROP\s+TRIGGER/i.test(text)
      const buildsIndex = /CREATE\s+INDEX/i.test(text)
      expect(locksReads && buildsIndex, f).toBe(false)
    }
  })

  it('every file that builds an index over existing rows raises the statement limit for itself', () => {
    for (const f of files) {
      const text = code(fs.readFileSync(path.join(dir, f), 'utf8'))
      if (/CREATE\s+INDEX/i.test(text)) expect(text, f).toMatch(/SET LOCAL statement_timeout = '2h'/)
    }
  })

  it('0113 brings an old pgvector extension up to date before the half precision index', () => {
    const text = code(read('0113'))
    expect(text).toMatch(/ARRAY\[0, 8\]/)
    expect(text).toMatch(/ALTER EXTENSION vector UPDATE/)
    expect(text.indexOf('ALTER EXTENSION vector UPDATE')).toBeLessThan(text.indexOf('CREATE INDEX'))
    expect(text.indexOf('SET LOCAL max_parallel_maintenance_workers = 0')).toBeGreaterThan(-1)
    expect(text.indexOf('SET LOCAL max_parallel_maintenance_workers = 0')).toBeLessThan(text.indexOf('CREATE INDEX'))
    // A lock timeout or deadlock is raised so the runner tries the file again.
    expect(text).toMatch(/WHEN lock_not_available OR deadlock_detected THEN\s+RAISE;/)
  })

  it('0114 runs each statement on its own, so one skipped statement cannot drop the rest', () => {
    const parts = read('0114').split('--> statement-breakpoint').filter((p) => code(p).trim())
    expect(parts.length).toBeGreaterThanOrEqual(5)
    for (const part of parts) {
      const statements = code(part).match(/(?:CREATE|ALTER|DROP)\s+(?:OR\s+REPLACE\s+)?(?:TABLE|FUNCTION|TRIGGER)/gi) ?? []
      expect(statements.length, part.slice(0, 80)).toBeLessThanOrEqual(1)
    }
  })

  it('0115 enables pg_trgm before creating the title index', () => {
    const text = read('0115')
    expect(text.indexOf('CREATE EXTENSION IF NOT EXISTS pg_trgm')).toBeGreaterThanOrEqual(0)
    expect(text.indexOf('pg_trgm')).toBeLessThan(text.indexOf('gin_trgm_ops'))
    expect(text).toMatch(/--> statement-breakpoint/)
  })

  it('0116 creates the counts table, both statement-level triggers and seeds last', () => {
    const text = read('0116')
    expect(text).toMatch(/CREATE TABLE IF NOT EXISTS kb_org_article_counts/)
    expect(text).toMatch(/AFTER INSERT ON kb_articles\s+REFERENCING NEW TABLE AS new_rows\s+FOR EACH STATEMENT/)
    expect(text).toMatch(/AFTER DELETE ON kb_articles\s+REFERENCING OLD TABLE AS old_rows\s+FOR EACH STATEMENT/)
    const lastInsert = text.lastIndexOf('INSERT INTO kb_org_article_counts')
    expect(lastInsert).toBeGreaterThan(text.lastIndexOf('CREATE TRIGGER'))
  })
})

describe('schema.ts matches the migrations', () => {
  it('kb_articles.sort_at is a nullable timestamptz', () => {
    const col = getTableConfig(kbArticles).columns.find((c) => c.name === 'sort_at')
    expect(col).toBeDefined()
    expect(col!.getSQLType()).toBe('timestamp with time zone')
    expect(col!.notNull).toBe(false)
  })

  it('kb_org_article_counts has an integer primary key org_id cascading from orgs and a not-null integer n', () => {
    const cfg = getTableConfig(kbOrgArticleCounts)
    expect(cfg.name).toBe('kb_org_article_counts')
    const org = cfg.columns.find((c) => c.name === 'org_id')!
    const n = cfg.columns.find((c) => c.name === 'n')!
    expect(org.primary).toBe(true)
    expect(org.getSQLType()).toBe('integer')
    expect(n.getSQLType()).toBe('integer')
    expect(n.notNull).toBe(true)
    expect(n.hasDefault).toBe(false)
    expect(cfg.foreignKeys[0].onDelete).toBe('cascade')
    expect(cfg.columns).toHaveLength(2)
  })
})

describe('schema.ts source_doc_id', () => {
  it('kb_articles.source_doc_id is a nullable text column, matching migration 0118', () => {
    const col = getTableConfig(kbArticles).columns.find((c) => c.name === 'source_doc_id')
    expect(col).toBeDefined()
    expect(col!.getSQLType()).toBe('text')
    expect(col!.notNull).toBe(false)
    expect(col!.hasDefault).toBe(false)
  })
})
