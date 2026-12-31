import { randomUUID } from 'node:crypto'
import { getTableColumns } from 'drizzle-orm'
import type { PgTable } from 'drizzle-orm/pg-core'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { aiAssessments, ticketReplies, tickets } from '@/lib/db/schema'
import { getTicketById } from '@/lib/db/queries/tickets'
import { updateAIDraftAction } from '@/lib/actions/tickets'

// The draft is on the ticket, with its buttons, while the AI is still scoring
// it. The real agent, action and queries run against real PostgreSQL here, and
// a person acts on the draft at exactly that moment.

const state = vi.hoisted(() => ({ getDb: vi.fn() }))
const run = vi.hoisted(() => ({ posts: [] as string[], automatic: true, confidence: 0.95, whileScoring: async () => {}, whileSending: async () => {} }))
vi.mock('@/lib/db/drizzle', () => state)
vi.mock('@/lib/mock-mode', () => ({ MOCK_EXTERNALS: false }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('@/lib/auth/org', () => ({ requireOrgAccess: vi.fn(async () => ({ ok: true, orgId: 1, userId: 1, role: 'owner' })) }))
vi.mock('@/lib/self-host-prompts/server', () => ({ firstAnswerPrompt: vi.fn(async () => null) }))
vi.mock('next/cache', () => ({ refresh: vi.fn() }))
vi.mock('@/lib/discourse/send', () => ({
  postToDiscourseTopic: vi.fn(async (_topic: string, content: string) => {
    run.posts.push(content)
    if (run.posts.length === 1) await run.whileSending()
    return { outcome: 'sent' as const, messageId: `p${run.posts.length}` }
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
  reserveAutoDeflect: vi.fn(async (_org: number, save: (tx: unknown, allowed: boolean) => Promise<void>) => { await save(state.getDb(), true); return true }),
}))
vi.mock('@/lib/db/queries/notifications', () => ({ createNotification: vi.fn() }))
vi.mock('@/lib/db/queries/feedback', () => ({ mapAnswerMessage: vi.fn(), mapCsatMessage: vi.fn() }))
vi.mock('@/lib/db/queries/csat', () => ({ mapCsatMessage: vi.fn() }))
vi.mock('@/lib/db/queries/kb-canaries', () => ({ canaryHoldActive: vi.fn(async () => false) }))
vi.mock('@/lib/kb/review-capture', () => ({ captureUnansweredQuestion: vi.fn() }))
vi.mock('@/lib/kb/usage', () => ({ countArticleUsage: vi.fn(), newAnswerId: () => 'a', recordAnswerSources: vi.fn() }))
vi.mock('@/lib/kb/support/runner', () => ({ scheduleSourceSupport: vi.fn() }))

const { runAIAgent } = await import('@/lib/ai/agent')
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
    Object.assign(run, { posts: [], automatic: true, confidence: 0.95, whileScoring: async () => {}, whileSending: async () => {} })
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

  it('approved: the customer gets the answer once', async () => {
    run.whileScoring = async () => { expect(await act('approve')).toBeNull() }
    await answer()
    expect(drafts()).toHaveLength(1)
    expect(await status()).toBe('approved')
  })

  it('dismissed: the draft is not sent', async () => {
    run.whileScoring = async () => { expect(await act('override')).toBeNull() }
    await answer()
    expect(drafts()).toHaveLength(0)
    expect(await status()).toBe('overridden')
  })

  it('approved, then scored too low: it stays approved', async () => {
    run.confidence = 0.4
    run.whileScoring = async () => { expect(await act('approve')).toBeNull() }
    await answer()
    expect(run.posts).toEqual(['the draft'])
    expect(await status()).toBe('approved')
  })

  it.each([
    ['dismissed', 'override', [], 'overridden'],
    ['edited', 'edit', ['**[Updated AI Answer]**\nmy own answer'], 'approved'],
  ])(
    '%s, then scored too low: no "a team member will follow up" message',
    async (_name, action, posts, after) => {
      run.confidence = 0.4
      run.whileScoring = async () => { expect(await act(action, 'my own answer')).toBeNull() }
      await answer()
      expect(run.posts).toEqual(posts)
      expect(await status()).toBe(after)
    }
  )

  it('nobody acts and the score is too low: the customer hears that a person will follow up', async () => {
    run.confidence = 0.4
    await answer()
    expect(run.posts).toHaveLength(1)
    expect(run.posts[0]).toContain('a team member will follow up shortly')
    expect(await status()).toBe('needs_human')
  })

  it('approved while the automatic answer is on its way: it is not posted twice', async () => {
    run.whileSending = async () => { expect((await act('approve'))?.error).toMatch(/already handled/) }
    await answer()
    expect(drafts()).toHaveLength(1)
    expect(await client`SELECT 1 FROM ticket_replies WHERE content = 'the draft'`).toHaveLength(1)
  })

  it('nobody acts: the automatic answer goes out once and waits for review', async () => {
    await answer()
    expect(drafts()).toHaveLength(1)
    expect(await status()).toBe('posted')
  })
})
