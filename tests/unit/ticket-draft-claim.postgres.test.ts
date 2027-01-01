import { randomUUID } from 'node:crypto'
import { getTableColumns } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { aiAssessments, ticketEvents, ticketReplies, tickets } from '@/lib/db/schema'
import {
  claimAIDraftTransition,
  finishAIDraftSend,
  getTicketById,
  restoreAIDraftClaim,
  updateTicketAIDraft,
  updateTicketAIDraftStatus,
} from '@/lib/db/queries/tickets'

// The guarantee that two people acting on one AI draft cannot both go through
// lives in claimAIDraftTransition's row lock, so it is checked against real
// PostgreSQL with several connections racing, not a mock.

const state = vi.hoisted(() => ({ getDb: vi.fn() }))
vi.mock('@/lib/db/drizzle', () => state)

const url = process.env.TEST_ACTIVITY_DATABASE_URL
const schema = `draftclaim_${randomUUID().replaceAll('-', '')}`
const ACTIONABLE = ['posted', 'needs_human'] as const

describe.skipIf(!url)('claiming an AI draft on PostgreSQL', () => {
  let admin: postgres.Sql
  let client: postgres.Sql

  beforeAll(async () => {
    admin = postgres(url!, { max: 1, onnotice: () => {} })
    await admin`CREATE SCHEMA ${admin(schema)}`
    // Several connections, so concurrent claims really do overlap.
    client = postgres(url!, {
      max: 8,
      prepare: false,
      onnotice: () => {},
      connection: { search_path: `${schema},pg_catalog`, lock_timeout: 5_000, statement_timeout: 8_000 },
    })
    state.getDb.mockReturnValue(drizzle(client))
    const columns = Object.values(getTableColumns(tickets)).flatMap((column) => {
      if (column.name === 'id') return 'id serial primary key'
      if (column.name === 'last_activity_at') return 'last_activity_at timestamptz not null default now()'
      return `"${column.name}" ${column.getSQLType()}`
    })
    await client.unsafe(`CREATE TABLE tickets (${columns.join(', ')})`)
    for (const [name, table] of [['ticket_events', ticketEvents], ['ticket_replies', ticketReplies], ['ai_assessments', aiAssessments]] as const) {
      const tableColumns = Object.values(getTableColumns(table)).map((column) =>
        column.name === 'id' ? 'id serial primary key' : `"${column.name}" ${column.getSQLType()}`
      )
      await client.unsafe(`CREATE TABLE ${name} (${tableColumns.join(', ')})`)
    }
  })

  afterAll(async () => {
    await client?.end()
    if (admin) {
      await admin`DROP SCHEMA IF EXISTS ${admin(schema)} CASCADE`
      await admin.end()
    }
  })

  beforeEach(async () => {
    await client`TRUNCATE tickets, ticket_events, ticket_replies RESTART IDENTITY CASCADE`
  })

  async function seed(status: string, org = 1, draft: string | null = 'the draft', skipReason: string | null = null) {
    const [row] = await client<{ id: number }[]>`
      INSERT INTO tickets (org_id, org_ticket_number, status, content, ai_draft, ai_draft_status, ai_draft_skip_reason)
      VALUES (${org}, 1, 'open', 'Question', ${draft}, ${status}, ${skipReason}) RETURNING id
    `
    return row.id
  }

  async function read(id: number) {
    const [row] = await client<{ status: string; draft: string | null; reason: string | null }[]>`
      SELECT ai_draft_status AS status, ai_draft AS draft, ai_draft_skip_reason AS reason FROM tickets WHERE id = ${id}
    `
    return row
  }

  it('lets exactly one of many simultaneous approvals win, round after round', async () => {
    // A race is timing-dependent, so repeat it: without the row lock a single
    // round can pass by luck.
    for (let round = 0; round < 25; round++) {
      const id = await seed('posted')
      const results = await Promise.all(
        Array.from({ length: 6 }, () => claimAIDraftTransition(id, 1, ACTIONABLE, 'approved'))
      )
      expect(results.filter(Boolean)).toHaveLength(1)
      expect((await read(id)).status).toBe('approved')
    }
  })

  it('lets exactly one of a simultaneous approve and dismiss win', async () => {
    const id = await seed('posted')
    const results = await Promise.all([
      claimAIDraftTransition(id, 1, ACTIONABLE, 'approved'),
      claimAIDraftTransition(id, 1, ACTIONABLE, 'overridden'),
    ])
    expect(results.filter(Boolean)).toHaveLength(1)
    const winner = results[0] ? 'approved' : 'overridden'
    expect((await read(id)).status).toBe(winner)
  })

  it('refuses a draft that was already approved or dismissed', async () => {
    const approved = await seed('approved')
    const dismissed = await seed('overridden')
    expect(await claimAIDraftTransition(approved, 1, ACTIONABLE, 'approved')).toBeNull()
    expect(await claimAIDraftTransition(dismissed, 1, ACTIONABLE, 'approved')).toBeNull()
    expect((await read(dismissed)).status).toBe('overridden')
  })

  it("never claims another org's ticket", async () => {
    const id = await seed('posted', 2)
    expect(await claimAIDraftTransition(id, 1, ACTIONABLE, 'approved')).toBeNull()
    expect((await read(id)).status).toBe('posted')
  })

  it('returns null for a ticket that does not exist', async () => {
    expect(await claimAIDraftTransition(999, 1, ACTIONABLE, 'approved')).toBeNull()
  })

  it('applies an edited draft and reports the one it replaced', async () => {
    const id = await seed('posted', 1, 'old draft')
    const claimed = await claimAIDraftTransition(id, 1, ACTIONABLE, 'approved', 'edited draft')
    expect(claimed?.ticket.ai_draft).toBe('edited draft')
    expect(claimed?.previous).toEqual({ status: 'posted', draft: 'old draft', skipReason: null })
    expect(await read(id)).toMatchObject({ status: 'approved', draft: 'edited draft' })
  })

  it('clears the skip reason when a held draft is approved', async () => {
    const id = await seed('needs_human', 1, 'held draft', 'low_confidence')
    const claimed = await claimAIDraftTransition(id, 1, ACTIONABLE, 'approved')
    expect(claimed?.previous.skipReason).toBe('low_confidence')
    expect((await read(id)).reason).toBeNull()
  })

  it('says whether the customer already has the draft from an automatic reply', async () => {
    const answerPosted = async (reply: { role: string; content: string } | null, newDraft?: string) => {
      await client`TRUNCATE tickets, ticket_replies RESTART IDENTITY CASCADE`
      const id = await seed('posted')
      if (reply) await client`INSERT INTO ticket_replies (ticket_id, author_role, content) VALUES (${id}, ${reply.role}, ${reply.content})`
      return (await claimAIDraftTransition(id, 1, ACTIONABLE, 'sending', newDraft))!.answerPosted
    }
    expect(await answerPosted({ role: 'ai', content: 'the draft' })).toBe(true)
    expect(await answerPosted(null)).toBe(false)
    expect(await answerPosted({ role: 'staff', content: 'the draft' })).toBe(false)
    expect(await answerPosted({ role: 'ai', content: 'an older draft' })).toBe(false)
    expect(await answerPosted({ role: 'ai', content: 'the draft' }, 'an edited draft')).toBe(true)
    expect(await answerPosted(null, 'an edited draft')).toBe(false)
  })

  it('restores the draft exactly as it was, including the skip reason', async () => {
    const id = await seed('needs_human', 1, 'held draft', 'low_confidence')
    const claimed = await claimAIDraftTransition(id, 1, ACTIONABLE, 'sending', 'edited draft')
    expect(await restoreAIDraftClaim(id, 1, claimed!.sendingSince!, claimed!.previous)).toBe(true)
    expect(await read(id)).toEqual({ status: 'needs_human', draft: 'held draft', reason: 'low_confidence' })
  })

  it('sends the edited text on approval after a refused edit, even when the earlier answer was posted', async () => {
    const id = await seed('posted')
    await client`INSERT INTO ticket_replies (ticket_id, author_role, content) VALUES (${id}, 'ai', 'the draft')`
    const edit = (await claimAIDraftTransition(id, 1, ACTIONABLE, 'sending', 'edited draft'))!
    await restoreAIDraftClaim(id, 1, edit.sendingSince!, { ...edit.previous, draft: edit.ticket.ai_draft })
    expect(await read(id)).toMatchObject({ status: 'posted', draft: 'edited draft' })

    const approval = await claimAIDraftTransition(id, 1, ACTIONABLE, 'sending')
    expect(approval).toMatchObject({ answerPosted: false, ticket: { ai_draft: 'edited draft' } })
    expect(await claimAIDraftTransition(id, 1, ACTIONABLE, 'sending')).toBeNull()
  })

  it('lets a restored draft be claimed again', async () => {
    const id = await seed('posted')
    const first = await claimAIDraftTransition(id, 1, ACTIONABLE, 'sending')
    await restoreAIDraftClaim(id, 1, first!.sendingSince!, first!.previous)
    expect(await claimAIDraftTransition(id, 1, ACTIONABLE, 'sending')).not.toBeNull()
  })

  it('leaves a draft alone when someone has acted on it since the claim', async () => {
    const id = await seed('posted')
    const claimed = await claimAIDraftTransition(id, 1, ACTIONABLE, 'sending')
    await client`UPDATE tickets SET ai_draft_status = 'overridden' WHERE id = ${id}`
    expect(await restoreAIDraftClaim(id, 1, claimed!.sendingSince!, claimed!.previous)).toBe(false)
    expect((await read(id)).status).toBe('overridden')
  })

  it("does not restore another org's ticket", async () => {
    const id = await seed('posted', 2)
    const claimed = await claimAIDraftTransition(id, 2, ACTIONABLE, 'sending')
    expect(await restoreAIDraftClaim(id, 1, claimed!.sendingSince!, claimed!.previous)).toBe(false)
    expect((await read(id)).status).toBe('sending')
  })

  const MINUTE = 60_000
  const startedAgo = (id: number, ms: number) =>
    client`UPDATE tickets SET ai_draft_sending_started_at = ${new Date(Date.now() - ms).toISOString()} WHERE id = ${id}`

  it('records when a send started, and clears it once the send has ended', async () => {
    const id = await seed('posted')
    const claimed = await claimAIDraftTransition(id, 1, ACTIONABLE, 'sending')
    expect(claimed?.sendingSince).toBeInstanceOf(Date)
    expect(await finishAIDraftSend(id, 1, claimed!.sendingSince!, 'approved')).toBe(true)
    const [row] = await client`SELECT ai_draft_status, ai_draft_sending_started_at FROM tickets WHERE id = ${id}`
    expect(row).toMatchObject({ ai_draft_status: 'approved', ai_draft_sending_started_at: null })
  })

  it('shows a send older than the cutoff as unconfirmed, and a newer one as sending', async () => {
    const id = await seed('sending')
    await startedAgo(id, 1 * MINUTE)
    expect((await getTicketById(id, 1))?.ai_draft_status).toBe('sending')
    await startedAgo(id, 3 * MINUTE)
    expect((await getTicketById(id, 1))?.ai_draft_status).toBe('unconfirmed')
  })

  it.each(['approved', 'sending'] as const)('lets exactly one of two clicks settle a stale send as %s', async (to) => {
    for (let round = 0; round < 10; round++) {
      const id = await seed('sending')
      await startedAgo(id, 3 * MINUTE)
      const results = await Promise.all([
        claimAIDraftTransition(id, 1, ['unconfirmed'], to),
        claimAIDraftTransition(id, 1, ['unconfirmed'], to),
      ])
      expect(results.filter(Boolean)).toHaveLength(1)
      expect(results.find(Boolean)?.previous.status).toBe('unconfirmed')
      expect((await read(id)).status).toBe(to)
    }
  })

  it('cannot settle a send that is still running', async () => {
    const id = await seed('posted')
    await claimAIDraftTransition(id, 1, ACTIONABLE, 'sending')
    expect(await claimAIDraftTransition(id, 1, ['unconfirmed'], 'sending')).toBeNull()
    expect(await claimAIDraftTransition(id, 1, ACTIONABLE, 'overridden')).toBeNull()
  })

  it('a slow first send cannot overwrite a newer one', async () => {
    const id = await seed('sending')
    await startedAgo(id, 3 * MINUTE)
    const [{ first }] = await client<{ first: string }[]>`SELECT ai_draft_sending_started_at AS first FROM tickets WHERE id = ${id}`
    const second = await claimAIDraftTransition(id, 1, ['unconfirmed'], 'sending')

    expect(await finishAIDraftSend(id, 1, new Date(first), 'unconfirmed')).toBe(false)
    expect(await restoreAIDraftClaim(id, 1, new Date(first), { status: 'posted', draft: 'x', skipReason: null })).toBe(false)
    expect(await read(id)).toMatchObject({ status: 'sending', draft: 'the draft' })
    expect(await finishAIDraftSend(id, 1, second!.sendingSince!, 'approved')).toBe(true)
  })

  it.each(['sending', 'unconfirmed', 'queued', 'approved', 'overridden'])('background drafting leaves a draft that is %s alone', async (status) => {
    const id = await seed(status)
    expect(await updateTicketAIDraft(id, 'a new draft')).toBe(false)
    await updateTicketAIDraftStatus(id, 'needs_human')
    expect(await read(id)).toEqual({ status, draft: 'the draft', reason: null })
    expect(await client`SELECT 1 FROM ticket_events`).toHaveLength(0)
  })

  it('a low score that arrives after Approve does not bring Approve back', async () => {
    const id = await seed('pending', 1, null)
    await updateTicketAIDraft(id, 'the draft')
    const claimed = await claimAIDraftTransition(id, 1, ACTIONABLE, 'sending')
    await finishAIDraftSend(id, 1, claimed!.sendingSince!, 'approved')
    await updateTicketAIDraftStatus(id, 'needs_human')
    expect((await read(id)).status).toBe('approved')
    expect(await claimAIDraftTransition(id, 1, ACTIONABLE, 'sending')).toBeNull()
  })

  it('background drafting still saves a draft nobody is sending', async () => {
    const id = await seed('pending', 1, null)
    expect(await updateTicketAIDraft(id, 'a new draft')).toBe(true)
    expect(await read(id)).toMatchObject({ status: 'posted', draft: 'a new draft' })
  })
})
