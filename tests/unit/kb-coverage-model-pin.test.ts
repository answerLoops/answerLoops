import { describe, it, expect, beforeEach, vi } from 'vitest'

// The coverage query decides "searchable" the way retrieval does: a vector made
// by the workspace's pinned embedding model.

const { calls } = vi.hoisted(() => ({ calls: [] as Array<{ sql: string; params: unknown[] }> }))

vi.mock('@/lib/db/drizzle', async () => {
  const { drizzle } = await import('drizzle-orm/pg-proxy')
  const db = drizzle(async (sqlText: string, params: unknown[]) => {
    calls.push({ sql: sqlText, params })
    return { rows: [] }
  })
  return { getDb: () => db }
})

// Load these once while the file is collected. Cold-loading them can take
// several seconds on a busy machine, and inside the first test that load
// counts against the test's 5s timeout. Later imports in this file reuse the
// packages loaded here.
await import('drizzle-orm/pg-proxy')
await import('@/lib/db/queries/kb-coverage')
await import('@/lib/kb/coverage')

beforeEach(() => { calls.length = 0 })

describe('getKnowledgeCoverage', () => {
  it('treats an article as searchable only when its model is the workspace pin', async () => {
    const { getKnowledgeCoverage } = await import('@/lib/db/queries/kb-coverage')
    await getKnowledgeCoverage(7)
    // Both the capped list and the workspace-wide counts use the same rule.
    expect(calls).toHaveLength(2)
    for (const call of calls) {
      const text = call.sql.replace(/\s+/g, ' ')
      expect(text).toContain('"embedding_vec" IS NOT NULL')
      expect(text).toContain('"model" = (SELECT embedding_model_in_use FROM orgs WHERE id = $')
      expect(call.params).toContain(7)
    }
  })
})

describe('statusOf with a stale model', () => {
  it('shows a published article on another model as not_searchable, not live', async () => {
    const { statusOf } = await import('@/lib/kb/coverage')
    expect(statusOf({ published: 1, searchable: false })).toBe('not_searchable')
  })
})
