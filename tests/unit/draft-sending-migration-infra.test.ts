import fs from 'fs'
import path from 'path'
import { getTableConfig } from 'drizzle-orm/pg-core'
import { describe, expect, it } from 'vitest'
import { tickets } from '@/lib/db/schema'

// The deploy-time parts of drizzle/0128_draft_sending.sql. Numbering across
// drizzle/ is checked in ticket-draft-skip-reason-migration-infra.test.ts.

const sql = fs
  .readFileSync(path.join(process.cwd(), 'drizzle/0128_draft_sending.sql'), 'utf-8')
  .split('\n')
  .filter((line) => !line.trim().startsWith('--'))
  .join('\n')
  .trim()

describe('0128 migration file', () => {
  it('only adds a nullable column with no default, so it neither rewrites the table nor fails on a re-run', () => {
    expect(sql).toBe('ALTER TABLE tickets ADD COLUMN IF NOT EXISTS ai_draft_sending_started_at TIMESTAMPTZ;')
  })

  it('agrees with the Drizzle column', () => {
    const column = getTableConfig(tickets).columns.find((c) => c.name === 'ai_draft_sending_started_at')
    expect(column?.getSQLType()).toBe('timestamp with time zone')
    expect(column?.notNull).toBe(false)
    expect(column?.hasDefault).toBe(false)
    expect(tickets.aiDraftSendingStartedAt.name).toBe('ai_draft_sending_started_at')
  })
})
