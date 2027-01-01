import { randomUUID } from 'node:crypto'
import { getTableColumns, sql } from 'drizzle-orm'
import type { PgTable } from 'drizzle-orm/pg-core'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { aiAssessments, notifications, ticketReplies, tickets } from '@/lib/db/schema'
import { markSendUnconfirmed } from '@/lib/db/queries/assessments'
import { ticketCardConditions, type TicketCardFilter } from '@/lib/db/queries/tickets'
import { handOverUnconfirmedAnswer } from '@/lib/tickets/unconfirmed-answer'
import type { SendResult } from '@/lib/channels/send-result'
import { updateAIDraftAction } from '@/lib/actions/tickets'

// An automatic answer the channel never confirmed, together with what a
// teammate does to its draft. Which of the two finishes first is up to timing,
// so this runs the real dashboard action against real PostgreSQL in both
// orders. Only the channel itself is a mock.

const state = vi.hoisted(() => ({ getDb: vi.fn() }))
const { postReply } = vi.hoisted(() => ({ postReply: vi.fn(async (): Promise<SendResult> => ({ outcome: 'rejected' })) }))
vi.mock('@/lib/db/drizzle', () => state)
vi.mock('@/lib/channels/post-reply', () => ({ postReply, postReplyToGithub: vi.fn() }))
vi.mock('@/lib/auth/org', () => ({ requireOrgAccess: vi.fn(async () => ({ ok: true, orgId: 1, userId: 1, role: 'owner' })) }))
vi.mock('@/lib/self-host-prompts/server', () => ({ firstAnswerPrompt: vi.fn(async () => null) }))
vi.mock('next/cache', () => ({ refresh: vi.fn() }))

const url = process.env.TEST_ACTIVITY_DATABASE_URL
const schema = `unconfirmed_${randomUUID().replaceAll('-', '')}`
const NOTICE = 'Automatic answer (95%) may not have been posted. Check the conversation, then reply — ticket #7'

describe.skipIf(!url)('an unconfirmed automatic answer on PostgreSQL', () => {
  let admin: postgres.Sql
  let client: postgres.Sql

  beforeAll(async () => {
    admin = postgres(url!, { max: 1, onnotice: () => {} })
    await admin`CREATE SCHEMA ${admin(schema)}`
    client = postgres(url!, {
      max: 8,
      prepare: false,
      onnotice: () => {},
      connection: { search_path: `${schema},pg_catalog`, lock_timeout: 5_000, statement_timeout: 8_000 },
    })
    state.getDb.mockReturnValue(drizzle(client))
    const create = (name: string, table: PgTable) => {
      const columns = Object.values(getTableColumns(table)).map((c) =>
        c.name === 'id' ? 'id serial primary key' : c.name === 'last_activity_at' ? 'last_activity_at timestamptz not null default now()' : `"${c.name}" ${c.getSQLType()}`
      )
      return client.unsafe(`CREATE TABLE ${name} (${columns.join(', ')})`)
    }
    await create('tickets', tickets)
    await create('ai_assessments', aiAssessments)
    await create('notifications', notifications)
    await create('ticket_replies', ticketReplies)
  })

  afterAll(async () => {
    await client?.end()
    if (admin) {
      await admin`DROP SCHEMA IF EXISTS ${admin(schema)} CASCADE`
      await admin.end()
    }
  })

  beforeEach(async () => {
    postReply.mockReset().mockResolvedValue({ outcome: 'rejected' })
    await client`TRUNCATE tickets, ai_assessments, notifications, ticket_replies RESTART IDENTITY`
  })

  // As it stands while the automatic send is running.
  async function answered() {
    const [{ id }] = await client<{ id: number }[]>`
      INSERT INTO tickets (org_id, org_ticket_number, status, content, source_platform, source_channel_id, ai_draft, ai_draft_status)
      VALUES (1, 7, 'open', 'Question', 'discord', 'C1', 'the draft', 'posted') RETURNING id
    `
    await client`INSERT INTO ai_assessments (ticket_id, confidence, answered_fully, auto_deflected) VALUES (${id}, 0.95, 1, 1)`
    return id
  }
  // What the agent does when its send comes back without a message id.
  async function automaticSendFails(id: number) {
    await markSendUnconfirmed(id)
    await handOverUnconfirmedAnswer(id, 1, 7)
  }
  const act = (id: number, action: 'approve' | 'override') => {
    const form = new FormData()
    form.set('ticketId', String(id))
    form.set('action', action)
    return updateAIDraftAction(null, form)
  }
  const draftStatus = async (id: number) => (await client<{ s: string }[]>`SELECT ai_draft_status AS s FROM tickets WHERE id = ${id}`)[0].s
  const notices = async () => (await client<{ message: string }[]>`SELECT message FROM notifications`).map((n) => n.message)
  const listed = async (filter: TicketCardFilter) =>
    (await state.getDb().select({ id: tickets.id }).from(tickets).where(sql`${ticketCardConditions[filter]}`)).length

  it('lists a confirmed answer as auto-answered only (control)', async () => {
    await answered()
    expect([await listed('autoDeflected'), await listed('needsReview')]).toEqual([1, 0])
    expect(await notices()).toEqual([])
  })

  it('moves the draft to a person, tells the team once, and changes lists', async () => {
    const id = await answered()
    await automaticSendFails(id)
    expect(await draftStatus(id)).toBe('needs_human')
    expect(await notices()).toEqual([NOTICE])
    expect([await listed('autoDeflected'), await listed('needsReview')]).toEqual([0, 1])
  })

  it('is still unconfirmed after a teammate dismisses the draft', async () => {
    const id = await answered()
    await automaticSendFails(id)
    expect(await act(id, 'override')).toBeNull()
    expect(await draftStatus(id)).toBe('overridden')
    expect([await listed('autoDeflected'), await listed('needsReview')]).toEqual([0, 1])
  })

  it('is still unconfirmed after a teammate approves the draft and it is posted', async () => {
    const id = await answered()
    await automaticSendFails(id)
    postReply.mockResolvedValue({ outcome: 'sent', messageId: 'posted-id' })
    expect(await act(id, 'approve')).toBeNull()
    expect(await draftStatus(id)).toBe('approved')
    expect(await client`SELECT source_message_id AS id FROM ticket_replies`).toMatchObject([{ id: 'posted-id' }])
    expect([await listed('autoDeflected'), await listed('needsReview')]).toEqual([0, 1])
    expect(await notices()).toEqual([NOTICE])
  })

  describe('when a teammate clicks Approve while the automatic send is running, and both sends fail', () => {
    async function expectHandedOverOnce(id: number) {
      expect(await draftStatus(id)).toBe('needs_human')
      expect(await notices()).toEqual([NOTICE])
      expect([await listed('autoDeflected'), await listed('needsReview')]).toEqual([0, 1])
    }

    it('hands the ticket over once if the automatic send fails first', async () => {
      const id = await answered()
      postReply.mockImplementation(async () => {
        await automaticSendFails(id)
        expect(await notices()).toEqual([])
        return { outcome: 'rejected' }
      })
      expect(await act(id, 'approve')).toHaveProperty('error')
      await expectHandedOverOnce(id)
    })

    it('hands the ticket over once if the approval fails first', async () => {
      const id = await answered()
      expect(await act(id, 'approve')).toHaveProperty('error')
      expect(await notices()).toEqual([])
      await automaticSendFails(id)
      await expectHandedOverOnce(id)
    })

    it('hands the ticket over once when they fail together, round after round', async () => {
      for (let round = 0; round < 25; round++) {
        await client`TRUNCATE tickets, ai_assessments, notifications RESTART IDENTITY`
        const id = await answered()
        let started!: () => void
        const sending = new Promise<void>((resolve) => { started = resolve })
        postReply.mockImplementation(async () => { started(); return { outcome: 'rejected' } })
        const approval = act(id, 'approve')
        await sending
        await Promise.all([approval, automaticSendFails(id)])
        await expectHandedOverOnce(id)
      }
    })
  })
})
