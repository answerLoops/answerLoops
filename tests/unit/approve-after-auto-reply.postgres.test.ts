import { randomUUID } from 'node:crypto'
import { getTableColumns } from 'drizzle-orm'
import type { PgTable } from 'drizzle-orm/pg-core'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { aiAssessments, ticketReplies, tickets } from '@/lib/db/schema'
import { getTicketById } from '@/lib/db/queries/tickets'
import { updateAIDraftAction } from '@/lib/actions/tickets'
import type { TicketCategory } from '@/types'

// After an automatic reply the draft stays on the ticket, with its buttons.
// The real agent, action and queries run against real PostgreSQL here. Only the
// AI and the forum are stand-ins, and the forum keeps what it was sent.

const state = vi.hoisted(() => ({ getDb: vi.fn() }))
const run = vi.hoisted(() => ({ posts: [] as string[], confirms: true }))
vi.mock('@/lib/db/drizzle', () => state)
vi.mock('@/lib/mock-mode', () => ({ MOCK_EXTERNALS: false }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('@/lib/auth/org', () => ({ requireOrgAccess: vi.fn(async () => ({ ok: true, orgId: 1, userId: 1, role: 'owner' })) }))
vi.mock('@/lib/self-host-prompts/server', () => ({ firstAnswerPrompt: vi.fn(async () => null) }))
vi.mock('next/cache', () => ({ refresh: vi.fn() }))
vi.mock('@/lib/discourse/send', () => ({
  postToDiscourseTopic: vi.fn(async (_topic: string, content: string) => {
    run.posts.push(content)
    return run.confirms ? { outcome: 'sent' as const, messageId: `p${run.posts.length}` } : { outcome: 'unknown' as const }
  }),
}))
vi.mock('@/lib/db/queries/integrations', () => ({
  getIntegration: vi.fn(async () => ({ enabled: 1, auto_deflect_enabled: 1, confidence_threshold: null })),
}))
vi.mock('@/lib/ai/assess', () => ({
  assessAnswer: vi.fn(async () => ({ confidence: 0.95, answered_fully: true, language_confirmed: true, reasoning: 'x' })),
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
const schema = `autoreply_${randomUUID().replaceAll('-', '')}`

describe.skipIf(!url)('acting on a draft after an automatic reply', () => {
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
    Object.assign(run, { posts: [], confirms: true })
    await client`TRUNCATE tickets, ticket_replies, ai_assessments RESTART IDENTITY`
    await client`
      INSERT INTO tickets (org_id, org_ticket_number, status, content, source_platform, source_channel_id, source_thread_id, ai_draft_status)
      VALUES (1, 7, 'open', 'Question', 'discourse', '42', '42', 'pending')`
  })

  const act = (action: string, fields: Record<string, string> = {}) => {
    const form = new FormData()
    for (const [k, v] of Object.entries({ ticketId: '1', action, ...fields })) form.set(k, v)
    return updateAIDraftAction(null, form)
  }
  const automaticReply = (category: TicketCategory = 'general_question', duplicates: { related_id: number; score: number }[] = []) =>
    runAIAgent(1, 'Question', '42', [], 1, 'discourse', category, duplicates as never, 7)
  const status = async () => (await getTicketById(1, 1))?.ai_draft_status
  const answers = () => run.posts.filter((p) => !p.includes('How would you rate'))
  const conversation = async () => (await client<{ content: string }[]>`SELECT content FROM ticket_replies ORDER BY id`).map((r) => r.content)

  it('Approve marks the draft approved and posts nothing', async () => {
    await automaticReply()
    expect(await act('approve')).toBeNull()
    expect(answers()).toHaveLength(1)
    expect(await status()).toBe('approved')
    expect(await conversation()).toEqual(['the draft'])
  })

  it('Approve posts nothing after a duplicate notice either, which is never scored', async () => {
    await automaticReply('bug', [{ related_id: 1, score: 0.99 }])
    expect(await act('approve')).toBeNull()
    expect(answers()).toHaveLength(1)
    expect(await status()).toBe('approved')
  })

  it('Edit still posts the correction', async () => {
    await automaticReply()
    expect(await act('edit', { newDraft: 'the right answer' })).toBeNull()
    expect(answers()).toHaveLength(2)
    expect(answers()[1]).toContain('the right answer')
    expect(await status()).toBe('approved')
  })

  it.each([
    ['scored answer', 'general_question', []],
    ['duplicate notice', 'bug', [{ related_id: 1, score: 0.99 }]],
  ] as const)('Approve still sends when the automatic %s was never confirmed', async (_name, category, duplicates) => {
    run.confirms = false
    await automaticReply(category, [...duplicates])
    run.confirms = true
    expect(await act('approve')).toBeNull()
    expect(answers()).toHaveLength(2)
    expect(await status()).toBe('approved')
  })
})
