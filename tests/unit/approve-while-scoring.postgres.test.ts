import { randomUUID } from 'node:crypto'
import { getTableColumns } from 'drizzle-orm'
import type { PgTable } from 'drizzle-orm/pg-core'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { aiAssessments, ticketReplies, tickets } from '@/lib/db/schema'
import { getTicketById, ticketCardConditions } from '@/lib/db/queries/tickets'
import { updateAIDraftAction } from '@/lib/actions/tickets'

// The draft is on the ticket, with its buttons, while the AI is still scoring
// it. The real agent, action and queries run against real PostgreSQL here, and
// a person acts on the draft at exactly that moment.

const state = vi.hoisted(() => ({ getDb: vi.fn() }))
const run = vi.hoisted(() => {
  const start = () => ({
    posts: [] as string[],
    automatic: true,
    withinLimit: true,
    confidence: 0.95,
    refuses: false,
    queued: false,
    whileScoring: async () => {},
    whileSending: async () => {},
    // Between saving a duplicate notice or a workaround, which are never
    // scored, and sending it.
    afterSaving: async () => {},
  })
  return { ...start(), start }
})
vi.mock('@/lib/db/drizzle', () => state)
vi.mock('@/lib/mock-mode', () => ({ MOCK_EXTERNALS: false }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('@/lib/auth/org', () => ({ requireOrgAccess: vi.fn(async () => ({ ok: true, orgId: 1, userId: 1, role: 'owner' })) }))
vi.mock('@/lib/self-host-prompts/server', () => ({ firstAnswerPrompt: vi.fn(async () => null) }))
vi.mock('next/cache', () => ({ refresh: vi.fn() }))
vi.mock('@/lib/discourse/send', () => ({
  postToDiscourseTopic: vi.fn(async (_topic: string, content: string) => {
    if (run.refuses) return { outcome: 'rejected' as const }
    run.posts.push(content)
    if (run.posts.length === 1) await run.whileSending()
    return run.queued ? { outcome: 'queued' as const } : { outcome: 'sent' as const, messageId: `p${run.posts.length}` }
  }),
}))
vi.mock('@/lib/db/queries/integrations', () => ({
  getIntegration: vi.fn(async () => ({ enabled: 1, auto_deflect_enabled: run.automatic ? 1 : 0, confidence_threshold: null })),
}))
vi.mock('@/lib/ai/assess', () => ({
  assessAnswer: vi.fn(async () => {
    await run.whileScoring()
    return { confidence: run.confidence, answered_fully: true, language_confirmed: true, reasoning: 'x' }
  }),
  shouldAutoDeflect: (a: { confidence: number }, threshold = 0.8) => a.confidence >= threshold,
  AUTO_DEFLECT_THRESHOLD: 0.8,
  ASSESS_MODEL: 'test-model',
}))
vi.mock('@mastra/core/agent', () => ({ Agent: class { async generate() { return { text: 'the draft' } } } }))
vi.mock('@/lib/ai/models', async (original) => ({ ...(await original<object>()), chatModel: vi.fn(async () => 'm') }))
vi.mock('@/lib/github/app', () => ({ getConfiguredRepos: vi.fn(async () => []), getInstallationOctokitById: vi.fn() }))
vi.mock('@/lib/billing/entitlements-server', () => ({ orgHasFeature: vi.fn(async () => false) }))
vi.mock('@/lib/billing/usage', () => ({
  reserveAutoDeflect: vi.fn(async (_org: number, save: (tx: unknown, allowed: boolean) => Promise<void>) => { await save(state.getDb(), run.withinLimit); return run.withinLimit }),
}))
vi.mock('@/lib/db/queries/tickets', async (original) => {
  const real = await original<typeof import('@/lib/db/queries/tickets')>()
  return {
    ...real,
    updateTicketAIDraft: async (id: number, draft: string) => {
      const saved = await real.updateTicketAIDraft(id, draft)
      await run.afterSaving()
      return saved
    },
  }
})
vi.mock('@/lib/ai/workaround', () => ({ pickWorkaround: vi.fn(async () => ({ answer: 'restart it' })) }))
vi.mock('@/lib/db/queries/notifications', () => ({ createNotification: vi.fn() }))
vi.mock('@/lib/db/queries/feedback', () => ({ mapAnswerMessage: vi.fn(), mapCsatMessage: vi.fn() }))
vi.mock('@/lib/db/queries/csat', () => ({ mapCsatMessage: vi.fn() }))
vi.mock('@/lib/db/queries/kb-canaries', () => ({ canaryHoldActive: vi.fn(async () => false) }))
vi.mock('@/lib/kb/review-capture', () => ({ captureUnansweredQuestion: vi.fn() }))
vi.mock('@/lib/kb/usage', () => ({ countArticleUsage: vi.fn(), newAnswerId: () => 'a', recordAnswerSources: vi.fn() }))
vi.mock('@/lib/kb/support/runner', () => ({ scheduleSourceSupport: vi.fn() }))

const { runAIAgent } = await import('@/lib/ai/agent')
const { createNotification } = await import('@/lib/db/queries/notifications')
const { mapAnswerMessage } = await import('@/lib/db/queries/feedback')
const url = process.env.TEST_ACTIVITY_DATABASE_URL
const schema = `scoring_${randomUUID().replaceAll('-', '')}`

describe.skipIf(!url)('acting on a draft while the AI is still scoring it', () => {
  let admin: postgres.Sql
  let client: postgres.Sql
  let db: ReturnType<typeof drizzle>

  beforeAll(async () => {
    admin = postgres(url!, { max: 1, onnotice: () => {} })
    await admin`CREATE SCHEMA ${admin(schema)}`
    client = postgres(url!, { max: 8, prepare: false, onnotice: () => {}, connection: { search_path: `${schema},pg_catalog`, lock_timeout: 5_000, statement_timeout: 8_000 } })
    db = drizzle(client)
    const create = (name: string, table: PgTable, extra = '') =>
      client.unsafe(`CREATE TABLE ${name} (${Object.values(getTableColumns(table)).map((c) =>
        c.name === 'id' ? 'id serial primary key' : c.name === 'last_activity_at' ? 'last_activity_at timestamptz not null default now()' : `"${c.name}" ${c.getSQLType()}`
      ).join(', ')}${extra})`)
    await create('tickets', tickets)
    await create('ticket_replies', ticketReplies)
    await create('ai_assessments', aiAssessments, ', unique (ticket_id)')
    await client`CREATE TABLE ticket_events (id serial primary key, ticket_id int, event_type text, old_value text, new_value text, actor text, created_at text)`
  })
  afterAll(async () => {
    await client?.end()
    if (admin) {
      await admin`DROP SCHEMA IF EXISTS ${admin(schema)} CASCADE`
      await admin.end()
    }
  })
  beforeEach(async () => {
    state.getDb.mockReturnValue(db)
    Object.assign(run, run.start())
    vi.mocked(createNotification).mockClear()
    vi.mocked(mapAnswerMessage).mockReset()
    await client`TRUNCATE tickets, ticket_replies, ai_assessments RESTART IDENTITY`
    await client`
      INSERT INTO tickets (org_id, org_ticket_number, status, content, source_platform, source_channel_id, source_thread_id, ai_draft_status)
      VALUES (1, 7, 'open', 'Question', 'discourse', '42', '42', 'pending')`
  })

  const act = (action: string, newDraft = '') => {
    const form = new FormData()
    for (const [k, v] of Object.entries({ ticketId: '1', action, newDraft })) form.set(k, v)
    return updateAIDraftAction(null, form)
  }
  const answer = () => runAIAgent(1, 'Question', '42', [], 1, 'discourse', 'general_question', [], 7)
  const status = async () => (await getTicketById(1, 1))?.ai_draft_status
  const drafts = () => run.posts.filter((p) => p.startsWith('the draft'))
  const notices = () => vi.mocked(createNotification).mock.calls.map(([, message]) => message)

  // The agent catches whatever is thrown inside it, so a check made there could
  // never fail a test. What the person got back is kept here and checked after.
  const during = (moment: 'whileScoring' | 'whileSending' | 'afterSaving', action: string, newDraft?: string) => {
    const person: { result?: Awaited<ReturnType<typeof act>> } = {}
    run[moment] = async () => { person.result = await act(action, newDraft) }
    return person
  }

  it('approved: the customer gets the answer once', async () => {
    const person = during('whileScoring', 'approve')
    await answer()
    expect(person.result).toBeNull()
    expect(drafts()).toHaveLength(1)
    expect(await status()).toBe('approved')
  })

  it('dismissed: the draft is not sent', async () => {
    const person = during('whileScoring', 'override')
    await answer()
    expect(person.result).toBeNull()
    expect(run.posts).toEqual([])
    expect(await status()).toBe('overridden')
  })

  // The three ways an answer is held for a person instead of being sent.
  const HELD: [string, Partial<typeof run>][] = [
    ['the score is too low', { confidence: 0.4 }],
    ['automatic replies are off', { automatic: false }],
    ['the plan limit is reached', { withinLimit: false }],
  ]

  describe.each(HELD)('%s', (_name, held) => {
    it.each([
      ['approved', 'approve', ['the draft'], 'approved'],
      ['dismissed', 'override', [], 'overridden'],
      ['edited', 'edit', ['**[Updated AI Answer]**\nmy own answer'], 'approved'],
    ])('%s: it stays that way, and nothing more is posted', async (_action, action, posts, after) => {
      Object.assign(run, held)
      const person = during('whileScoring', action, 'my own answer')
      await answer()
      expect(person.result).toBeNull()
      expect(run.posts).toEqual(posts)
      expect(await status()).toBe(after)
      expect(notices()).toEqual([])
    })

    it('nobody acts: the draft waits for a person, who is told once', async () => {
      Object.assign(run, held)
      await answer()
      expect(drafts()).toEqual([])
      expect(run.posts).toHaveLength(run.automatic ? 1 : 0)
      if (run.automatic) expect(run.posts[0]).toContain('a team member will follow up shortly')
      expect(await status()).toBe('needs_human')
      expect(notices()).toHaveLength(1)
    })
  })

  describe('the platform refuses the reply', () => {
    it.each([
      ['approve', {}],
      ['edit', {}],
      ['approve', { confidence: 0.4 }],
      ['approve', { automatic: false }],
    ])('%s (%o): the ticket needs review and the team is told once', async (action, setup) => {
      Object.assign(run, setup, { refuses: true })
      const person = during('whileScoring', action, 'my own answer')
      await answer()
      expect(person.result?.error).toBeTruthy()
      expect(await status()).toBe('needs_human')
      expect(notices()).toEqual([expect.stringContaining('could not be posted')])
    })

    it('after an automatic answer: an edit that is refused needs review, and nobody is told the customer has no answer', async () => {
      await answer()
      vi.mocked(createNotification).mockClear()
      run.refuses = true
      expect((await act('edit', 'my own answer'))?.error).toBeTruthy()
      expect(await status()).toBe('needs_human')
      expect(notices()).toEqual([])
    })
  })

  // Neither is ever scored, so a person can only get there first between the
  // draft being saved and being sent.
  describe.each([
    ['duplicate notice', [{ related_id: 1, score: 0.99 }], []],
    ['workaround', [], [{ question: 'q', answer: 'restart it' }]],
  ])('%s', (_name, duplicates, priorAnswers) => {
    const report = () => runAIAgent(1, 'Question', '42', priorAnswers as never, 1, 'discourse', 'bug', duplicates as never, 7)

    it('dismissed before it goes out: nothing is sent', async () => {
      const person = during('afterSaving', 'override')
      await report()
      expect(person.result).toBeNull()
      expect(run.posts).toEqual([])
      expect(await status()).toBe('overridden')
    })

    it('approved before it goes out: the customer gets it once', async () => {
      const person = during('afterSaving', 'approve')
      await report()
      expect(person.result).toBeNull()
      expect(run.posts).toHaveLength(1)
      expect(await status()).toBe('approved')
    })

    it('approved before it goes out, and refused: the ticket needs review', async () => {
      run.refuses = true
      const person = during('afterSaving', 'approve')
      await report()
      expect(person.result?.error).toBeTruthy()
      expect(await status()).toBe('needs_human')
      expect(notices()).toContainEqual(expect.stringContaining('could not be posted'))
    })
  })

  it('approved while the automatic answer is on its way: it is not posted twice', async () => {
    const person = during('whileSending', 'approve')
    await answer()
    expect(person.result?.error).toMatch(/already handled/)
    expect(drafts()).toHaveLength(1)
    expect(await client`SELECT 1 FROM ticket_replies WHERE content = 'the draft'`).toHaveLength(1)
  })

  it('the message can\'t be mapped to the ticket: Approve still doesn\'t post the answer again', async () => {
    vi.mocked(mapAnswerMessage).mockRejectedValue(new Error('the database blinked'))
    await answer()
    expect(await act('approve')).toBeNull()
    expect(drafts()).toHaveLength(1)
    expect(await status()).toBe('approved')
    expect(await client`SELECT 1 FROM ticket_replies WHERE content = 'the draft'`).toHaveLength(1)
  })

  it('the forum holds the automatic answer for a moderator: Approve queues no second copy, during or after', async () => {
    run.queued = true
    const person = during('whileSending', 'approve')
    await answer()
    expect(person.result?.error).toMatch(/already handled/)
    expect(await status()).toBe('queued')
    expect((await act('approve'))?.error).toMatch(/already handled/)
    expect(drafts()).toHaveLength(1)
    expect(await client`SELECT 1 FROM ticket_replies`).toHaveLength(0)
    expect(await act('confirm_approved')).toBeNull()
    expect(await status()).toBe('approved')
  })

  describe('once the moderator has decided on an automatic answer', () => {
    const shownAs = async () => {
      const on = async (card: 'needsReview' | 'autoDeflected') =>
        (await state.getDb().select({ id: tickets.id }).from(tickets).where(ticketCardConditions[card])).length === 1
      return { needsReview: await on('needsReview'), autoAnswered: await on('autoDeflected') }
    }
    const heldReason = async () => (await client`SELECT held_reason FROM ai_assessments`)[0].held_reason

    beforeEach(async () => {
      run.queued = true
      await answer()
      expect(await heldReason()).toBe('send_queued')
      expect(await shownAs()).toEqual({ needsReview: true, autoAnswered: false })
    })

    it('approved: the ticket counts as answered and nothing is left to check', async () => {
      expect(await act('confirm_approved')).toBeNull()
      expect(await heldReason()).toBeNull()
      expect(await shownAs()).toEqual({ needsReview: false, autoAnswered: true })
    })

    it('rejected: the customer has no answer, so it still needs review', async () => {
      expect(await act('confirm_rejected')).toBeNull()
      expect(await shownAs()).toEqual({ needsReview: true, autoAnswered: false })
    })
  })

  it('nobody acts: the automatic answer goes out once and waits for review', async () => {
    await answer()
    expect(drafts()).toHaveLength(1)
    expect(await status()).toBe('posted')
  })
})
