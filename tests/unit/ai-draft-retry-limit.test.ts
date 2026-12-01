import { describe, it, expect, vi, beforeEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { drizzle } from 'drizzle-orm/pg-proxy'
import { getTableColumns } from 'drizzle-orm'
import { getTableConfig } from 'drizzle-orm/pg-core'
import { tickets } from '@/lib/db/schema'

// A ticket whose AI draft failed used to stay "AI pending", and the
// stuck-ticket sweep re-ran its whole background job every five minutes for
// 24 hours: triage, embedding and the agent again each time, plus the
// new-ticket notification, push and email. These tests pin the bounded
// retry: an exclusive claim that counts attempts and waits longer between
// them, a cap after which the ticket is handed to a person, and the
// migration and schema that carry the counters.
//
// There is no live database here. The claim is exercised through drizzle's
// pg-proxy driver against a small in-memory model of one tickets row. The
// model applies a condition only when the compiled SQL actually contains it,
// with the parameter the query bound for it, so dropping a condition from
// the query changes what the model does and fails these tests.

const ROOT = process.cwd()
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf-8')
const MINUTE = 60_000

interface Row {
  id: number
  orgId: number
  aiDraftStatus: string
  status: string
  aiDraftAttempts: number
  aiDraftLastAttemptAt: number | null
  createdAt: number
  updatedAt: string
}

function rowValues(row: Row): unknown[] {
  return Object.keys(getTableColumns(tickets)).map((key) => {
    switch (key) {
      case 'id': return row.id
      case 'orgId': return row.orgId
      case 'orgTicketNumber': return 1
      case 'aiDraftStatus': return row.aiDraftStatus
      case 'status': return row.status
      case 'aiDraftAttempts': return row.aiDraftAttempts
      case 'aiDraftLastAttemptAt': return row.aiDraftLastAttemptAt === null ? null : new Date(row.aiDraftLastAttemptAt).toISOString()
      case 'createdAt': return new Date(row.createdAt).toISOString()
      case 'updatedAt': return row.updatedAt
      case 'content': return 'How do I reset my password?'
      case 'sourcePlatform': return 'discord'
      case 'priority': return 'medium'
      case 'lastActivityAt': return new Date(row.createdAt).toISOString()
      default: return null
    }
  })
}

// Parameter bound at "$n" right after `prefix` in the compiled SQL, or undefined.
function paramAfter(sql: string, params: unknown[], prefix: string): unknown {
  const idx = sql.indexOf(prefix)
  if (idx === -1) return undefined
  const m = /^\$(\d+)/.exec(sql.slice(idx + prefix.length))
  return m ? params[Number(m[1]) - 1] : undefined
}

function makeFakeDb(row: Row, clock: { now: number }) {
  const claimSql: string[] = []
  const db = drizzle(async (rawSql: string, params: unknown[]) => {
    const s = rawSql.replace(/\s+/g, ' ')
    if (!s.startsWith('update "tickets" set "ai_draft_attempts"')) return { rows: [] }
    claimSql.push(s)
    const now = clock.now
    let ok = true
    const id = paramAfter(s, params, '"tickets"."id" = ')
    if (id !== undefined) ok &&= row.id === id
    const org = paramAfter(s, params, '"tickets"."org_id" = ')
    if (org !== undefined) ok &&= row.orgId === org
    if (s.includes("ai_draft_status = 'pending'")) ok &&= row.aiDraftStatus === 'pending'
    if (s.includes("AND status = 'open'")) ok &&= row.status === 'open'
    const max = paramAfter(s, params, 'ai_draft_attempts < ')
    if (max !== undefined) ok &&= row.aiDraftAttempts < Number(max)
    const minAge = paramAfter(s, params, 'created_at::timestamptz < now() - (')
    if (minAge !== undefined) ok &&= row.createdAt < now - Number(minAge) * MINUTE
    if (s.includes("created_at::timestamptz > now() - interval '24 hours'")) ok &&= row.createdAt > now - 24 * 60 * MINUTE
    const base = paramAfter(s, params, 'ai_draft_last_attempt_at < now() - (')
    if (base !== undefined && s.includes('(1 << ai_draft_attempts)') && s.includes('ai_draft_last_attempt_at IS NULL OR')) {
      ok &&= row.aiDraftLastAttemptAt === null
        || row.aiDraftLastAttemptAt < now - Number(base) * 2 ** row.aiDraftAttempts * MINUTE
    }
    if (!ok) return { rows: [] }
    // The SET clause: count the attempt and record when it was made.
    if (s.includes('"ai_draft_attempts" = "tickets"."ai_draft_attempts" + 1')) row.aiDraftAttempts += 1
    if (s.includes('"ai_draft_last_attempt_at" = now()')) row.aiDraftLastAttemptAt = now
    return { rows: [rowValues(row)] }
  })
  return { db, claimSql }
}

async function loadQueries(db: unknown) {
  vi.doMock('@/lib/db/drizzle', () => ({ getDb: () => db }))
  vi.resetModules()
  return import('@/lib/db/queries/tickets')
}

const T0 = Date.UTC(2026, 10, 30, 12, 0, 0)

function stuckRow(overrides: Partial<Row> = {}): Row {
  return {
    id: 9,
    orgId: 4,
    aiDraftStatus: 'pending',
    status: 'open',
    aiDraftAttempts: 0,
    aiDraftLastAttemptAt: null,
    createdAt: T0 - 6 * MINUTE,
    updatedAt: new Date(T0 - 6 * MINUTE).toISOString(),
    ...overrides,
  }
}

beforeEach(() => {
  vi.resetModules()
})

describe('claimStuckTicketForRetry — exclusive, counted, backed off, capped', () => {
  it('claims a stuck ticket once, and an overlapping claim at the same moment gets nothing', async () => {
    const row = stuckRow()
    const clock = { now: T0 }
    const { db } = makeFakeDb(row, clock)
    const q = await loadQueries(db)

    const first = await q.claimStuckTicketForRetry(9, 4)
    expect(first?.id).toBe(9)
    expect(row.aiDraftAttempts).toBe(1)

    // A second sweep (or a second bot replica) racing for the same ticket.
    const second = await q.claimStuckTicketForRetry(9, 4)
    expect(second).toBeNull()
    expect(row.aiDraftAttempts).toBe(1)
  })

  it('waits longer before each retry: 5, then 10, then 20 minutes after the previous claim', async () => {
    const row = stuckRow()
    const clock = { now: T0 }
    const { db } = makeFakeDb(row, clock)
    const q = await loadQueries(db)

    expect(await q.claimStuckTicketForRetry(9, 4)).not.toBeNull() // retry 1

    clock.now = T0 + 9 * MINUTE
    expect(await q.claimStuckTicketForRetry(9, 4)).toBeNull() // too soon for retry 2
    clock.now = T0 + 11 * MINUTE
    expect(await q.claimStuckTicketForRetry(9, 4)).not.toBeNull() // retry 2

    clock.now = T0 + 30 * MINUTE
    expect(await q.claimStuckTicketForRetry(9, 4)).toBeNull() // 19 min later: too soon for retry 3
    clock.now = T0 + 32 * MINUTE
    expect(await q.claimStuckTicketForRetry(9, 4)).not.toBeNull() // retry 3
    expect(row.aiDraftAttempts).toBe(3)
  })

  it(`stops at MAX_AI_DRAFT_RETRIES, however long the ticket waits`, async () => {
    const row = stuckRow({ aiDraftAttempts: 3, aiDraftLastAttemptAt: T0 - 5 * 60 * MINUTE, createdAt: T0 - 6 * 60 * MINUTE })
    const clock = { now: T0 }
    const { db } = makeFakeDb(row, clock)
    const q = await loadQueries(db)

    expect(q.MAX_AI_DRAFT_RETRIES).toBe(3)
    expect(await q.claimStuckTicketForRetry(9, 4)).toBeNull()
    expect(row.aiDraftAttempts).toBe(3)
  })

  it('claims nothing when the draft is no longer pending, the ticket is closed, or the org is wrong', async () => {
    for (const [overrides, orgId] of [
      [{ aiDraftStatus: 'posted' }, 4],
      [{ aiDraftStatus: 'needs_human' }, 4],
      [{ status: 'resolved' }, 4],
      [{}, 5],
    ] as const) {
      const row = stuckRow(overrides)
      const { db } = makeFakeDb(row, { now: T0 })
      const q = await loadQueries(db)
      expect(await q.claimStuckTicketForRetry(9, orgId)).toBeNull()
      expect(row.aiDraftAttempts).toBe(0)
    }
  })

  it('keeps the existing window: not before 5 minutes, not after 24 hours', async () => {
    for (const createdAt of [T0 - 2 * MINUTE, T0 - 25 * 60 * MINUTE]) {
      const row = stuckRow({ createdAt })
      const { db } = makeFakeDb(row, { now: T0 })
      const q = await loadQueries(db)
      expect(await q.claimStuckTicketForRetry(9, 4)).toBeNull()
    }
  })

  it('leaves updated_at alone, so the claim does not look like a change to the ticket', async () => {
    const row = stuckRow()
    const { db, claimSql } = makeFakeDb(row, { now: T0 })
    const q = await loadQueries(db)
    await q.claimStuckTicketForRetry(9, 4)
    const setClause = claimSql[0].slice(0, claimSql[0].indexOf(' where '))
    expect(setClause).not.toContain('updated_at')
  })
})

describe('getStuckPendingTickets — discovery uses the same eligibility as the claim', () => {
  it('only lists tickets the claim would accept', async () => {
    const calls: { sql: string; params: unknown[] }[] = []
    const db = drizzle(async (sqlText: string, params: unknown[]) => {
      calls.push({ sql: sqlText.replace(/\s+/g, ' '), params })
      return { rows: [] }
    })
    const q = await loadQueries(db)
    await q.getStuckPendingTickets()
    await q.claimStuckTicketForRetry(9, 4)

    const [discovery, claim] = calls
    const where = (s: string) => s.slice(s.toLowerCase().indexOf('where'))
    for (const fragment of [
      "ai_draft_status = 'pending'",
      "status = 'open'",
      'ai_draft_attempts <',
      "interval '24 hours'",
      '(1 << ai_draft_attempts)',
      'ai_draft_last_attempt_at IS NULL OR',
    ]) {
      expect(where(discovery.sql)).toContain(fragment)
      expect(where(claim.sql)).toContain(fragment)
    }
    expect(discovery.params).toEqual([3, 5, 5])
    expect(discovery.sql).toContain('LIMIT 50')
    // Not make_interval(mins => ...): that named-argument form with a bind
    // parameter broke this query in production.
    expect(discovery.sql).not.toContain('make_interval')
  })
})

describe('markAIDraftFailed / failExhaustedAIDraftRetries — the terminal status', () => {
  async function capture(fn: (q: Awaited<ReturnType<typeof loadQueries>>) => Promise<unknown>, rows: unknown[][] = []) {
    const calls: { sql: string; params: unknown[] }[] = []
    const db = drizzle(async (sqlText: string, params: unknown[]) => {
      calls.push({ sql: sqlText.replace(/\s+/g, ' '), params })
      return { rows }
    })
    const q = await loadQueries(db)
    const result = await fn(q)
    return { calls, result }
  }

  it('hands the ticket to a person with the draft_failed reason, only while it is still pending', async () => {
    const { calls, result } = await capture((q) => q.markAIDraftFailed(9, { onlyIfRetriesExhausted: false }), [[9]])
    expect(result).toBe(true)
    const { sql, params } = calls[0]
    expect(sql).toMatch(/^update "tickets" set "ai_draft_status" = \$1, "ai_draft_skip_reason" = \$2/)
    expect(params.slice(0, 2)).toEqual(['needs_human', 'draft_failed'])
    expect(sql).toContain('"tickets"."ai_draft_status" = $5')
    expect(params[4]).toBe('pending')
    // A non-retryable failure does not wait for the retries to run out.
    expect(sql).not.toContain('ai_draft_attempts')
  })

  it('for a retryable failure, changes the ticket only once its retries are used up', async () => {
    const { calls, result } = await capture((q) => q.markAIDraftFailed(9, { onlyIfRetriesExhausted: true }))
    expect(result).toBe(false) // nothing matched: the sweep keeps retrying
    expect(calls[0].sql).toContain('"tickets"."ai_draft_attempts" >= $6')
    expect(calls[0].params[5]).toBe(3)
  })

  it('reaps exhausted tickets only after the last retry had its full wait to finish', async () => {
    const { calls, result } = await capture((q) => q.failExhaustedAIDraftRetries(), [[9, 4, 2]])
    expect(result).toEqual([{ id: 9, orgId: 4, orgTicketNumber: 2 }])
    const { sql, params } = calls[0]
    expect(sql).toContain('"tickets"."ai_draft_status" = $4')
    expect(params[3]).toBe('pending')
    expect(sql).toContain('"tickets"."ai_draft_attempts" >= $6')
    expect(params[5]).toBe(3)
    expect(sql).toContain('(1 << ai_draft_attempts)')
    expect(sql).toContain('returning "id", "org_id", "org_ticket_number"')
  })
})

describe('claimNewTicketAnnouncement — one announcement per ticket', () => {
  it('stamps new_ticket_notified_at only while it is null, and reports whether it did', async () => {
    const calls: string[] = []
    let announced = false
    const db = drizzle(async (sqlText: string) => {
      calls.push(sqlText)
      if (sqlText.includes('"new_ticket_notified_at" is null') && !announced) {
        announced = true
        return { rows: [[9]] }
      }
      return { rows: [] }
    })
    const q = await loadQueries(db)
    expect(await q.claimNewTicketAnnouncement(9)).toBe(true)
    expect(await q.claimNewTicketAnnouncement(9)).toBe(false)
    expect(calls[0]).toMatch(/^update "tickets" set "new_ticket_notified_at" = now\(\)/)
  })
})

describe('drizzle/0097_ai_draft_retry_limit.sql', () => {
  const MIGRATION = 'drizzle/0097_ai_draft_retry_limit.sql'
  const stripComments = (s: string) =>
    s.split('\n').filter((line) => !/^\s*--(?!> statement-breakpoint)/.test(line)).join('\n')
  const statements = () =>
    stripComments(read(MIGRATION)).split('--> statement-breakpoint').map((s) => s.trim()).filter(Boolean)

  it('has a number no other migration uses, after 0095', () => {
    const files = fs.readdirSync(path.join(ROOT, 'drizzle')).filter((f) => f.endsWith('.sql')).sort()
    expect(files.filter((f) => f.startsWith('0097_'))).toEqual([path.basename(MIGRATION)])
    expect(files.indexOf(path.basename(MIGRATION))).toBeGreaterThan(files.findIndex((f) => f.startsWith('0095_')))
  })

  it('runs one statement per breakpoint, each idempotent', () => {
    const stmts = statements()
    expect(stmts).toHaveLength(4)
    for (const s of stmts) {
      expect(s.match(/;/g)?.length ?? 0).toBe(1)
      if (/^ALTER TABLE/i.test(s)) expect(s).toMatch(/ADD COLUMN IF NOT EXISTS/i)
    }
  })

  it('adds the attempt counter, the attempt time and the announcement time', () => {
    const sql = statements().join('\n')
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS ai_draft_attempts INTEGER NOT NULL DEFAULT 0;/)
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS ai_draft_last_attempt_at TIMESTAMPTZ;/)
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS new_ticket_notified_at TIMESTAMPTZ;/)
  })

  it('marks existing tickets as already announced, so a retry of an old ticket does not announce it again', () => {
    const backfill = statements().find((s) => /^UPDATE tickets/i.test(s))
    expect(backfill).toBeDefined()
    expect(backfill).toMatch(/SET new_ticket_notified_at = now\(\)/)
    expect(backfill).toMatch(/WHERE new_ticket_notified_at IS NULL/)
  })

  it('agrees with lib/db/schema.ts', () => {
    const cols = getTableConfig(tickets).columns
    const attempts = cols.find((c) => c.name === 'ai_draft_attempts')
    expect(attempts?.getSQLType()).toBe('integer')
    expect(attempts?.notNull).toBe(true)
    expect(attempts?.hasDefault).toBe(true)
    for (const name of ['ai_draft_last_attempt_at', 'new_ticket_notified_at']) {
      const col = cols.find((c) => c.name === name)
      expect(col?.getSQLType()).toBe('timestamp with time zone')
      expect(col?.notNull).toBe(false)
    }
  })
})

describe('bot/index.ts — the sweep hands exhausted tickets to a person', () => {
  const src = read('bot/index.ts')
  const fnIdx = src.indexOf('function startStuckTicketSweep(')
  const body = src.slice(fnIdx, src.indexOf('\n}\n', fnIdx))

  it('reaps exhausted tickets and notifies each one, before looking for retry candidates', () => {
    const reapIdx = body.indexOf('failExhaustedAIDraftRetries(STUCK_DRAFT_THRESHOLD_MINUTES)')
    const notifyIdx = body.indexOf('notifyDraftFailed(id, orgId, orgTicketNumber)')
    const discoverIdx = body.indexOf('getStuckPendingTickets(STUCK_DRAFT_THRESHOLD_MINUTES)')
    expect(reapIdx).toBeGreaterThan(-1)
    expect(notifyIdx).toBeGreaterThan(reapIdx)
    expect(discoverIdx).toBeGreaterThan(notifyIdx)
  })

  it('uses the shared threshold rather than a local copy that could drift from the claim', () => {
    expect(src).not.toContain('STUCK_TICKET_THRESHOLD_MINUTES')
  })
})
