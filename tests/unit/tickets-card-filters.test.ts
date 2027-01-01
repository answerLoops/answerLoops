import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { drizzle } from 'drizzle-orm/postgres-js'
import { PgDialect, PgSelectBase } from 'drizzle-orm/pg-core'

// The dashboard stat cards link to /tickets?<filter>=1. getTickets has to apply
// the same definition the card's number uses, or the card says 4 and the list
// shows a different count.

const { getDb } = vi.hoisted(() => ({ getDb: vi.fn() }))
vi.mock('@/lib/db/drizzle', () => ({ getDb }))

interface Captured {
  sql: string
  params: unknown[]
}

function captureSelects(): Captured[] {
  const captured: Captured[] = []
  vi.spyOn(PgSelectBase.prototype as unknown as { _prepare: () => unknown }, '_prepare').mockImplementation(function (this: unknown) {
    captured.push((this as { toSQL(): Captured }).toSQL())
    return { execute: () => Promise.resolve([]) }
  })
  return captured
}

async function whereFor(filters: Record<string, boolean>) {
  const captured = captureSelects()
  const { getTickets } = await import('@/lib/db/queries/tickets')
  await getTickets(filters, 7)
  // The select list names every column, so only the WHERE clause is meaningful.
  const { sql, params } = captured[0]
  return { sql: sql.slice(sql.indexOf(' where ')), params }
}

// The shared SLA breach rule, rendered the way it appears in a query.
let breachRule: string

beforeEach(async () => {
  vi.clearAllMocks()
  getDb.mockReturnValue(drizzle.mock())
  const { slaAnyBreachedSql } = await import('@/lib/sla/breach-sql')
  breachRule = new PgDialect().sqlToQuery(slaAnyBreachedSql).sql
})
afterEach(() => vi.restoreAllMocks())

describe('getTickets card filters', () => {
  it('adds no card condition when no card filter is set (control)', async () => {
    const { sql } = await whereFor({})
    expect(sql).not.toContain('ai_assessments')
    expect(sql).not.toContain('sla_response_met')
    expect(sql).not.toContain('ai_draft_status')
  })

  it('autoDeflected keeps tickets with a deflected assessment and drops duplicates', async () => {
    const { sql } = await whereFor({ autoDeflected: true })
    expect(sql).toMatch(/!= 'duplicate'/)
    expect(sql).toMatch(/a\.auto_deflected = 1/)
  })

  it('autoDeflected leaves out an automatic answer the channel never confirmed', async () => {
    const { sql } = await whereFor({ autoDeflected: true })
    expect(sql).toMatch(/a\.auto_deflected = 1 AND COALESCE\(a\.held_reason, ''\) NOT IN \('send_unconfirmed', 'send_queued'\)/)
  })

  it('needsReview keeps open tickets with a non-deflected assessment', async () => {
    const { sql } = await whereFor({ needsReview: true })
    expect(sql).toMatch(/= 'open'/)
    expect(sql).toMatch(/a\.auto_deflected = 0/)
  })

  it('needsReview also keeps an automatic answer the channel never confirmed', async () => {
    const { sql } = await whereFor({ needsReview: true })
    expect(sql).toMatch(/\(a\.auto_deflected = 0 OR a\.held_reason IN \('send_unconfirmed', 'send_queued'\)\)/)
  })

  it('pendingDraft keeps open tickets whose AI draft is pending', async () => {
    const { sql } = await whereFor({ pendingDraft: true })
    expect(sql).toMatch(/"status" = 'open'/)
    expect(sql).toMatch(/"ai_draft_status" = 'pending'/)
  })

  // The breach rule itself is checked against PostgreSQL in
  // sla-breach-sql.postgres.test.ts. Here: each filter uses that shared rule.
  it('slaBreached keeps tickets that breached a response or resolve target, excluding duplicates', async () => {
    const { sql } = await whereFor({ slaBreached: true })
    expect(sql).toContain(breachRule)
    expect(sql).toMatch(/!= 'duplicate'/)
  })

  it('pastTarget keeps open or in-progress tickets that breached a response or resolve target', async () => {
    const { sql } = await whereFor({ pastTarget: true })
    expect(sql).toMatch(/"status" IN \('open', 'in_progress'\)/)
    expect(sql).toContain(breachRule)
  })

  it('combines every filter with the org scope instead of widening it', async () => {
    const { sql, params } = await whereFor({ needsReview: true, slaBreached: true })
    expect(sql).toContain('"tickets"."org_id" =')
    expect(params).toContain(7)
    expect(sql).toMatch(/a\.auto_deflected = 0/)
    expect(sql).toContain(breachRule)
  })
})

describe('getTicketStats card counts', () => {
  it('counts each card with the same condition its ticket list filters on', async () => {
    const captured = captureSelects()
    const { getTicketStats } = await import('@/lib/db/queries/tickets')
    await getTicketStats(7)

    const wheres = captured.map(({ sql }) => sql.slice(sql.indexOf(' where ')))
    for (const [filter, pattern] of [
      ['autoDeflected', /a\.auto_deflected = 1/],
      ['needsReview', /a\.auto_deflected = 0/],
      ['pendingDraft', /"ai_draft_status" = 'pending'/],
      ['pastTarget', `"status" IN ('open', 'in_progress')`],
    ] as const) {
      const matches = (w: string) => (typeof pattern === 'string' ? w.includes(pattern) : pattern.test(w))
      const listWhere = (await whereFor({ [filter]: true })).sql
      expect(matches(listWhere)).toBe(true)
      expect(wheres.some((w) => matches(w) && w.includes('"tickets"."org_id" ='))).toBe(true)
    }
  })
})
