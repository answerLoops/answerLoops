import { beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { drizzle } from 'drizzle-orm/pg-proxy'
import { getTableConfig } from 'drizzle-orm/pg-core'
import { PROMPT_ASKS, PROMPT_MOMENTS } from '@/lib/self-host-prompts/moments'

// Storage for the self-hosted prompts:
//   drizzle/0098_self_host_prompts.sql
//   lib/db/schema.ts                    (selfHostPromptState, selfHostPromptClicks)
//   lib/db/queries/self-host-prompts.ts
//
// No database: the queries run against drizzle's pg-proxy driver, which hands
// over the compiled SQL and parameters instead of opening a connection.

const ROOT = process.cwd()
const DRIZZLE_DIR = path.join(ROOT, 'drizzle')
const MIGRATION = '0098_self_host_prompts.sql'
const migrationSql = () => fs.readFileSync(path.join(DRIZZLE_DIR, MIGRATION), 'utf-8').replace(/--[^\n]*/g, '')
const list = (values: readonly string[]) => values.map((v) => `'${v}'`).join(', ')

describe(`drizzle/${MIGRATION}`, () => {
  it('creates the state table: one row per person per ask, removed with the person', () => {
    const sql = migrationSql()
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS self_host_prompt_state \(/)
    expect(sql).toMatch(/user_id INTEGER NOT NULL REFERENCES users\(id\) ON DELETE CASCADE/)
    expect(sql).toMatch(/ask TEXT NOT NULL CHECK/)
    expect(sql).toMatch(/PRIMARY KEY \(user_id, ask\)/)
    for (const col of ['snoozed_at', 'dismissed_at', 'clicked_at', 'last_moment_at']) {
      expect(sql).toMatch(new RegExp(`\\b${col} TIMESTAMPTZ,`))
    }
    expect(sql).toMatch(/updated_at TIMESTAMPTZ NOT NULL DEFAULT now\(\)/)
  })

  it('creates the per-moment click counter, with no user ids', () => {
    const sql = migrationSql()
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS self_host_prompt_clicks \(/)
    expect(sql).toMatch(/clicks INTEGER NOT NULL DEFAULT 0/)
    expect(sql.slice(sql.indexOf('self_host_prompt_clicks'))).not.toMatch(/user_id/)
  })

  it('limits asks and moments to the allowlists in lib/self-host-prompts/moments.ts', () => {
    const sql = migrationSql()
    expect(sql).toContain(`CHECK (ask IN (${list(PROMPT_ASKS)}))`)
    const momentChecks = sql.match(/CHECK \((last_moment|moment) IN \(([^)]*)\)\)/g) ?? []
    expect(momentChecks).toHaveLength(2)
    for (const c of momentChecks) expect(c).toContain(`IN (${list(PROMPT_MOMENTS)})`)
  })

  it('only creates new tables and can be applied twice', () => {
    const statements = migrationSql().split(';').map((s) => s.trim()).filter(Boolean)
    expect(statements).toHaveLength(2)
    for (const s of statements) expect(s).toMatch(/^CREATE TABLE IF NOT EXISTS/)
    // ON DELETE CASCADE is a clause, not a statement; only statement keywords are refused.
    expect(migrationSql()).not.toMatch(/^\s*(DROP|ALTER|TRUNCATE|UPDATE|DELETE)\b/im)
    expect(fs.readFileSync(path.join(DRIZZLE_DIR, MIGRATION), 'utf-8')).toContain('--> statement-breakpoint')
  })

  it('is picked up by the runner after 0097 with a unique number', () => {
    const files = fs.readdirSync(DRIZZLE_DIR).filter((f) => f.endsWith('.sql')).sort()
    expect(files.indexOf(MIGRATION)).toBeGreaterThan(files.indexOf('0097_ai_draft_retry_limit.sql'))
    expect(files.filter((f) => f.startsWith('0098_'))).toEqual([MIGRATION])
  })
})

describe('lib/db/schema.ts matches the migration', () => {
  it('selfHostPromptState', async () => {
    const { selfHostPromptState } = await import('@/lib/db/schema')
    const config = getTableConfig(selfHostPromptState)
    expect(config.name).toBe('self_host_prompt_state')
    const cols = Object.fromEntries(config.columns.map((c) => [c.name, c]))
    expect(Object.keys(cols).sort()).toEqual(
      ['ask', 'clicked_at', 'dismissed_at', 'last_moment', 'last_moment_at', 'snoozed_at', 'updated_at', 'user_id'].sort()
    )
    expect(config.primaryKeys).toHaveLength(1)
    expect(config.primaryKeys[0].columns.map((c) => c.name)).toEqual(['user_id', 'ask'])
    expect(cols.user_id.notNull).toBe(true)
    expect(cols.ask.notNull).toBe(true)
    for (const c of ['snoozed_at', 'dismissed_at', 'clicked_at', 'last_moment_at', 'updated_at']) {
      expect(cols[c].getSQLType()).toBe('timestamp with time zone')
    }
    for (const c of ['snoozed_at', 'dismissed_at', 'clicked_at', 'last_moment', 'last_moment_at']) {
      expect(cols[c].notNull).toBe(false)
    }
    expect(cols.updated_at.notNull).toBe(true)
    const [fk] = config.foreignKeys
    expect(getTableConfig(fk.reference().foreignTable).name).toBe('users')
    expect(fk.onDelete).toBe('cascade')
  })

  it('selfHostPromptClicks', async () => {
    const { selfHostPromptClicks } = await import('@/lib/db/schema')
    const config = getTableConfig(selfHostPromptClicks)
    expect(config.name).toBe('self_host_prompt_clicks')
    const cols = Object.fromEntries(config.columns.map((c) => [c.name, c]))
    expect(Object.keys(cols).sort()).toEqual(['clicks', 'last_clicked_at', 'moment'])
    expect(cols.moment.primary).toBe(true)
    expect(cols.clicks.notNull).toBe(true)
    expect(cols.clicks.hasDefault).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// Query layer
// ---------------------------------------------------------------------------

const { calls, rowsFor } = vi.hoisted(() => ({
  calls: [] as { sql: string; params: unknown[] }[],
  rowsFor: [] as { match: string; rows: unknown[][] }[],
}))

const fakeDb = drizzle(async (sql: string, params: unknown[]) => {
  calls.push({ sql, params })
  const hit = rowsFor.find((r) => sql.includes(r.match))
  return { rows: hit ? hit.rows : [] }
})

vi.mock('@/lib/db/drizzle', () => ({ getDb: () => fakeDb }))

const queries = () => import('@/lib/db/queries/self-host-prompts')

beforeEach(() => {
  calls.length = 0
  rowsFor.length = 0
})

describe('getPromptStates', () => {
  it("reads one person's rows and files them by ask", async () => {
    const { getPromptStates } = await queries()
    const when = new Date('2026-11-01T00:00:00Z')
    rowsFor.push({ match: 'select', rows: [['feedback', when, null, null, 'milestone_50'], ['star', null, null, when, 'milestone_25']] })
    const states = await getPromptStates(9)
    expect(states.feedback).toMatchObject({ lastMoment: 'milestone_50' })
    expect(states.feedback!.snoozedAt).toBeInstanceOf(Date)
    expect(states.star).toMatchObject({ lastMoment: 'milestone_25' })
    expect(states.star!.clickedAt).toBeInstanceOf(Date)
    expect(calls[0].sql).toMatch(/from "self_host_prompt_state" where "self_host_prompt_state"\."user_id" = \$1/)
    expect(calls[0].params).toEqual([9])
  })

  it('is null for each ask never shown, and ignores an unknown ask', async () => {
    const { getPromptStates } = await queries()
    rowsFor.push({ match: 'select', rows: [['docs', null, null, null, null]] })
    expect(await getPromptStates(9)).toEqual({ star: null, feedback: null })
  })
})

describe('markMomentShown', () => {
  it("upserts the row for the moment's ask, only ever moving the moment forward", async () => {
    const { markMomentShown } = await queries()
    await markMomentShown(4, 'milestone_50')
    const { sql, params } = calls[0]
    expect(sql).toMatch(/insert into "self_host_prompt_state"/)
    expect(sql).toMatch(/on conflict \("user_id","ask"\) do update/)
    expect(sql).toMatch(/CASE WHEN .* > .* THEN excluded\.last_moment ELSE "self_host_prompt_state"\."last_moment" END/)
    expect(sql).toContain("WHEN 'first_answer' THEN 0 WHEN 'milestone_25' THEN 1 WHEN 'milestone_50' THEN 2")
    expect(params).toEqual(expect.arrayContaining([4, 'feedback', 'milestone_50']))
  })

  it('files the first answer and the 25 card under the star ask', async () => {
    const { markMomentShown } = await queries()
    await markMomentShown(4, 'first_answer')
    await markMomentShown(4, 'milestone_25')
    expect(calls[0].params).toEqual(expect.arrayContaining(['star', 'first_answer']))
    expect(calls[1].params).toEqual(expect.arrayContaining(['star', 'milestone_25']))
  })
})

describe('dismissPrompt', () => {
  it('"Not now" stamps snoozed_at on that person\'s row for that ask only', async () => {
    const { dismissPrompt } = await queries()
    await dismissPrompt(4, 'milestone_25', 'snooze')
    const update = calls.find((c) => c.sql.startsWith('update'))!
    expect(update.sql).toMatch(/set "snoozed_at" = now\(\)/)
    expect(update.sql).not.toMatch(/dismissed_at/)
    expect(update.sql).toMatch(/where \("self_host_prompt_state"\."user_id" = \$1 and "self_host_prompt_state"\."ask" = \$2\)/)
    expect(update.params).toEqual([4, 'star'])
  })

  it('"Don\'t ask again" stamps dismissed_at, for the feedback ask on the 50 card', async () => {
    const { dismissPrompt } = await queries()
    await dismissPrompt(4, 'milestone_50', 'forever')
    const update = calls.find((c) => c.sql.startsWith('update'))!
    expect(update.sql).toMatch(/set "dismissed_at" = now\(\)/)
    expect(update.sql).not.toMatch(/snoozed_at/)
    expect(update.params).toEqual([4, 'feedback'])
  })

  it('records the answered moment first, so it never comes back', async () => {
    const { dismissPrompt } = await queries()
    await dismissPrompt(4, 'milestone_25', 'snooze')
    expect(calls[0].sql).toMatch(/insert into "self_host_prompt_state"/)
    expect(calls[0].params).toEqual(expect.arrayContaining([4, 'milestone_25']))
  })
})

describe('recordPromptClick', () => {
  it("increments the per-moment counter and marks that ask's link as followed by the signed-in person", async () => {
    const { recordPromptClick } = await queries()
    await recordPromptClick(4, 'milestone_50')
    expect(calls[0].sql).toMatch(/insert into "self_host_prompt_clicks"/)
    expect(calls[0].sql).toMatch(/on conflict \("moment"\) do update set "clicks" = "self_host_prompt_clicks"\."clicks" \+ 1/)
    expect(calls[0].params).toContain('milestone_50')
    const update = calls.find((c) => c.sql.startsWith('update'))!
    expect(update.sql).toMatch(/"clicked_at" = COALESCE\("self_host_prompt_state"\."clicked_at", now\(\)\)/)
    expect(update.params).toEqual([4, 'feedback'])
  })

  it('only counts when nobody is signed in', async () => {
    const { recordPromptClick } = await queries()
    await recordPromptClick(null, 'first_answer')
    expect(calls).toHaveLength(1)
    expect(calls[0].sql).toMatch(/insert into "self_host_prompt_clicks"/)
  })
})

describe('counts', () => {
  it('countApprovedAIAnswers counts approved drafts in one org', async () => {
    const { countApprovedAIAnswers } = await queries()
    rowsFor.push({ match: 'COUNT', rows: [[1]] })
    expect(await countApprovedAIAnswers(3)).toBe(1)
    expect(calls[0].sql).toMatch(/"tickets"\."org_id" = \$1 and "tickets"\."ai_draft_status" = \$2/)
    expect(calls[0].params).toEqual([3, 'approved'])
  })

  it('countAIAnsweredQuestions counts auto-answered and approved tickets, without duplicates', async () => {
    const { countAIAnsweredQuestions } = await queries()
    rowsFor.push({ match: 'COUNT', rows: [[30]] })
    expect(await countAIAnsweredQuestions(3)).toBe(30)
    const { sql, params } = calls[0]
    expect(sql).toMatch(/"tickets"\."org_id" = \$1/)
    expect(sql).toMatch(/"tickets"\."status" <> \$2/)
    expect(params).toEqual([3, 'duplicate'])
    expect(sql).toMatch(/"tickets"\."ai_draft_status" = 'approved' OR EXISTS/)
    expect(sql).toMatch(/a\.auto_deflected = 1 AND COALESCE\(a\.held_reason, ''\) NOT IN \('send_unconfirmed', 'send_queued'\)/)
  })
})
