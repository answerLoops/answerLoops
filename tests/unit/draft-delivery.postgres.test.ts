import { randomUUID } from 'node:crypto'
import { getTableColumns } from 'drizzle-orm'
import type { PgTable } from 'drizzle-orm/pg-core'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { aiAssessments, ticketReplies, tickets } from '@/lib/db/schema'
import { getTicketById } from '@/lib/db/queries/tickets'
import { updateAIDraftAction } from '@/lib/actions/tickets'

// Approving a draft from the button to the platform and back: the real action
// and the real senders against real PostgreSQL. Only the platform is a stand-in.
// It keeps what it was sent, so a customer seeing a reply twice shows up here.

const state = vi.hoisted(() => ({ getDb: vi.fn() }))
const platform = vi.hoisted(() => ({
  posts: [] as string[],
  answer: 'ok' as 'ok' | 'accepts, then times out' | 'refuses' | 'queues',
}))
vi.mock('@/lib/db/drizzle', () => state)
vi.mock('@/lib/mock-mode', () => ({ MOCK_EXTERNALS: false }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('@/lib/db/queries/integrations', () => ({
  getIntegration: vi.fn(async () => ({ enabled: 1, bot_token: 'key', team_id: 'https://forum.example.com', bot_username: 'support' })),
}))
vi.mock('@/lib/auth/org', () => ({ requireOrgAccess: vi.fn(async () => ({ ok: true, orgId: 1, userId: 1, role: 'owner' })) }))
vi.mock('@/lib/self-host-prompts/server', () => ({ firstAnswerPrompt: vi.fn(async () => null) }))
vi.mock('next/cache', () => ({ refresh: vi.fn() }))

async function deliver(body: string): Promise<Response> {
  if (platform.answer === 'refuses') return new Response(JSON.stringify({ ok: false, error: 'not_allowed' }), { status: 403 })
  platform.posts.push(body)
  if (platform.answer === 'accepts, then times out') throw new DOMException('The operation timed out', 'TimeoutError')
  if (platform.answer === 'queues') return new Response(JSON.stringify({ success: true, action: 'enqueued', pending_count: 1 }))
  return new Response(JSON.stringify({ ok: true, id: 900 + platform.posts.length, ts: `17.${platform.posts.length}` }))
}
vi.mock('@/lib/discourse/client', () => ({
  discourseFetch: vi.fn(async (...args: unknown[]) => deliver(JSON.stringify(args))),
}))

const url = process.env.TEST_ACTIVITY_DATABASE_URL
const schema = `delivery_${randomUUID().replaceAll('-', '')}`

describe.skipIf(!url).each(['discourse', 'slack'])('approving a draft on %s', (source) => {
  let admin: postgres.Sql
  let client: postgres.Sql
  let db: ReturnType<typeof drizzle>

  beforeAll(async () => {
    admin = postgres(url!, { max: 1, onnotice: () => {} })
    await admin`CREATE SCHEMA ${admin(`${schema}_${source}`)}`
    client = postgres(url!, {
      max: 8,
      prepare: false,
      onnotice: () => {},
      connection: { search_path: `${schema}_${source},pg_catalog`, lock_timeout: 5_000, statement_timeout: 8_000 },
    })
    db = drizzle(client)
    const create = (name: string, table: PgTable) => {
      const columns = Object.values(getTableColumns(table)).map((c) =>
        c.name === 'id' ? 'id serial primary key' : c.name === 'last_activity_at' ? 'last_activity_at timestamptz not null default now()' : `"${c.name}" ${c.getSQLType()}`
      )
      return client.unsafe(`CREATE TABLE ${name} (${columns.join(', ')})`)
    }
    await create('tickets', tickets)
    await create('ticket_replies', ticketReplies)
    await create('ai_assessments', aiAssessments)
  })

  afterAll(async () => {
    await client?.end()
    if (admin) {
      await admin`DROP SCHEMA IF EXISTS ${admin(`${schema}_${source}`)} CASCADE`
      await admin.end()
    }
  })

  beforeEach(async () => {
    state.getDb.mockReturnValue(db)
    platform.posts = []
    platform.answer = 'ok'
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => deliver(String(init?.body))))
    await client`TRUNCATE tickets, ticket_replies, ai_assessments RESTART IDENTITY`
    await client`
      INSERT INTO tickets (org_id, org_ticket_number, status, content, source_platform, source_channel_id, source_thread_id, ai_draft, ai_draft_status)
      VALUES (1, 7, 'open', 'Question', ${source}, '42', '42', 'the draft', 'posted')
    `
  })
  afterEach(() => { vi.unstubAllGlobals() })

  const act = (action: string, fields: Record<string, string> = {}) => {
    const form = new FormData()
    for (const [k, v] of Object.entries({ ticketId: '1', action, ...fields })) form.set(k, v)
    return updateAIDraftAction(null, form)
  }
  const status = async () => (await getTicketById(1, 1))?.ai_draft_status
  const conversation = async () => (await client<{ content: string }[]>`SELECT content FROM ticket_replies`).map((r) => r.content)
  const threeMinutesPass = () =>
    client`UPDATE tickets SET ai_draft_sending_started_at = ai_draft_sending_started_at - interval '3 minutes' WHERE id = 1`

  it('posts once and is approved', async () => {
    expect(await act('approve')).toBeNull()
    expect(await status()).toBe('approved')
    expect(platform.posts).toHaveLength(1)
    expect(await conversation()).toEqual(['the draft'])
  })

  it('ends unconfirmed when the platform took the reply and the answer was lost, and approving again posts nothing', async () => {
    platform.answer = 'accepts, then times out'
    expect((await act('approve'))?.error).toMatch(/may already be posted/)
    expect(await status()).toBe('unconfirmed')

    platform.answer = 'ok'
    expect((await act('approve'))?.error).toMatch(/already handled/)
    expect((await act('edit', { newDraft: 'better' }))?.error).toMatch(/already handled/)
    expect(platform.posts).toHaveLength(1)
  })

  it('puts the draft back for review when the platform refuses it', async () => {
    platform.answer = 'refuses'
    expect((await act('edit', { newDraft: 'better' }))?.error).toMatch(/could not be posted/)
    expect(await status()).toBe('needs_human')
    // The edit is kept, so it can be sent again after a reload.
    expect((await getTicketById(1, 1))?.ai_draft).toBe('better')
  })

  it('It was posted, clicked twice at once, settles the draft once and posts nothing', async () => {
    platform.answer = 'accepts, then times out'
    await act('approve')
    const results = await Promise.all([act('confirm_posted'), act('confirm_posted')])
    expect(results.filter((r) => r?.error)).toHaveLength(1)
    expect(await status()).toBe('approved')
    expect(platform.posts).toHaveLength(1)
    expect(await conversation()).toEqual(['the draft'])
  })

  it('Post it again, clicked twice at once, posts one more time', async () => {
    platform.answer = 'accepts, then times out'
    await act('approve')
    platform.answer = 'ok'
    const results = await Promise.all([act('post_again'), act('post_again')])
    expect(results.filter((r) => r?.error)).toHaveLength(1)
    expect(await status()).toBe('approved')
    expect(platform.posts).toHaveLength(2)
  })

  it.each(['ok', 'accepts, then times out', 'refuses'] as const)(
    'never looks handled when the database fails after the send (platform: %s)',
    async (answer) => {
      platform.answer = answer
      // The claim goes through; every write after the platform's answer fails.
      let claimed = false
      state.getDb.mockImplementation(() => {
        if (claimed) throw new Error('database unavailable')
        return new Proxy(db, {
          get: (target, key, receiver) => key === 'transaction'
            ? async (run: never) => { const result = await target.transaction(run); claimed = true; return result }
            : Reflect.get(target, key, receiver),
        })
      })
      expect((await act('approve'))?.error).toMatch(/couldn't be updated/)

      state.getDb.mockReturnValue(db)
      expect(await status()).toBe('sending')
      await threeMinutesPass()
      expect(await status()).toBe('unconfirmed')
      expect(await act('confirm_posted')).toBeNull()
    }
  )

  // Only Discourse holds replies for a moderator.
  if (source === 'discourse') describe('when the forum holds it for a moderator', () => {
    beforeEach(async () => {
      platform.answer = 'queues'
      expect(await act('approve')).toBeNull()
      platform.answer = 'ok'
    })

    it('waits as queued, with nothing recorded as posted, also after the two minutes', async () => {
      expect(await status()).toBe('queued')
      await client`UPDATE tickets SET ai_draft_sending_started_at = now() - interval '1 hour' WHERE id = 1`
      expect(await status()).toBe('queued')
      expect((await getTicketById(1, 1))?.ai_draft).toBe('the draft')
      expect(await conversation()).toEqual([])
    })

    it.each(['approve', 'edit', 'post_again', 'override', 'confirm_posted'])('is left alone by %s from a page opened before it was approved', async (action) => {
      expect((await act(action, { newDraft: 'better' }))?.error).toMatch(/already handled/)
      expect(platform.posts).toHaveLength(1)
    })

    it('joins the conversation once, when two people record that it was approved', async () => {
      const results = await Promise.all([act('confirm_approved'), act('confirm_approved')])
      expect(results.filter((r) => r?.error)).toHaveLength(1)
      expect(await status()).toBe('approved')
      expect(await conversation()).toEqual(['the draft'])
      expect(platform.posts).toHaveLength(1)
    })

    it('is dismissed when a person records that it was rejected', async () => {
      expect(await act('confirm_rejected')).toBeNull()
      expect(await status()).toBe('overridden')
      expect(await conversation()).toEqual([])
    })
  })

  if (source === 'discourse') it('a resend that gets held is not settled by It was posted from before the resend', async () => {
    platform.answer = 'accepts, then times out'
    await act('approve')
    expect(await status()).toBe('unconfirmed')
    platform.answer = 'queues'
    expect(await act('post_again')).toBeNull()

    expect((await act('confirm_posted'))?.error).toMatch(/already handled/)
    expect(await status()).toBe('queued')
    expect(await conversation()).toEqual([])
    expect(await act('confirm_approved')).toBeNull()
    expect(await conversation()).toEqual(['the draft'])
  })
})
