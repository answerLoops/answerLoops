import { randomUUID } from 'node:crypto'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SendResult } from '@/lib/channels/send-result'
import { runMigrations } from '@/lib/db/migrate'
import { getTicketById, recordAnswerLoopsReply } from '@/lib/db/queries/tickets'
import { createOwnDatabase, type OwnDatabase } from './helpers/pg-own-database'

// A reply the platform refuses must not cost the person their edit (#1035).
// This runs the real action against the shipped schema; only the platform and
// the signed-in person are replaced.

const h = vi.hoisted(() => ({
  getDb: vi.fn(),
  postReply: vi.fn(async (..._args: unknown[]): Promise<SendResult> => ({ outcome: 'rejected' })),
}))
vi.mock('@/lib/db/drizzle', () => h)
vi.mock('@/lib/channels/post-reply', () => ({ postReply: h.postReply, postReplyToGithub: vi.fn() }))
vi.mock('@/lib/self-host-prompts/server', () => ({ firstAnswerPrompt: vi.fn(async () => null) }))
vi.mock('@/lib/auth/org', () => ({ requireOrgAccess: vi.fn(async () => ({ ok: true, orgId: 1, userId: 7, role: 'admin', userName: null })) }))
vi.mock('next/cache', () => ({ refresh: vi.fn() }))

const url = process.env.TEST_ACTIVITY_DATABASE_URL

describe.skipIf(!url)('a refused edit on PostgreSQL', () => {
  let own: OwnDatabase
  let client: postgres.Sql

  beforeAll(async () => {
    own = await createOwnDatabase(url!, `refused_edit_${randomUUID().replaceAll('-', '')}`)
    client = postgres(own.url, { max: 2, prepare: false, onnotice: () => {} })
    h.getDb.mockReturnValue(drizzle(client))
    await runMigrations()
    await client`INSERT INTO orgs (id, name) VALUES (1, 'Workspace') ON CONFLICT DO NOTHING`
  }, 120_000)

  afterAll(async () => {
    await client?.end()
    await own?.drop()
  })

  beforeEach(() => { h.postReply.mockClear() })

  let number = 0
  const seed = async (status: string) => (await client<{ id: number }[]>`
    INSERT INTO tickets (org_id, org_ticket_number, source_platform, source_channel_id, content, ai_draft, ai_draft_status)
    VALUES (1, ${1000 + ++number}, 'slack', 'C1', 'Question', 'the draft', ${status}) RETURNING id`)[0].id

  const act = async (ticketId: number, fields: Record<string, string>) => {
    const form = new FormData()
    for (const [key, value] of Object.entries({ ticketId: String(ticketId), ...fields })) form.set(key, value)
    return (await import('@/lib/actions/tickets')).updateAIDraftAction(null, form)
  }
  const saved = async (id: number) => {
    const ticket = await getTicketById(id, 1)
    return { draft: ticket?.ai_draft, status: ticket?.ai_draft_status }
  }

  it('is still there on reload, and Approve then sends it once', async () => {
    const id = await seed('needs_human')
    expect((await act(id, { action: 'edit', newDraft: 'my edit' }))?.error).toMatch(/^Saved on the ticket/)
    expect(await saved(id)).toEqual({ draft: 'my edit', status: 'needs_human' })

    h.postReply.mockClear()
    h.postReply.mockResolvedValueOnce({ outcome: 'sent', messageId: 'msg-1' })
    expect(await act(id, { action: 'approve' })).toBeNull()
    expect(h.postReply).toHaveBeenCalledTimes(1)
    expect(h.postReply.mock.calls[0][1]).toBe('my edit')
    expect(await saved(id)).toEqual({ draft: 'my edit', status: 'approved' })
    await act(id, { action: 'approve' })
    expect(h.postReply).toHaveBeenCalledTimes(1)
  })

  it('leaves the draft as it was when it was Approve that was refused', async () => {
    const id = await seed('needs_human')
    await act(id, { action: 'approve' })
    expect(await saved(id)).toEqual({ draft: 'the draft', status: 'needs_human' })
  })

  it('goes to AI needs review after an automatic reply already gave the customer the earlier draft, and can be sent', async () => {
    const id = await seed('posted')
    await recordAnswerLoopsReply(id, 'the draft', { messageId: 'auto-1' })
    await act(id, { action: 'edit', newDraft: 'my edit' })
    expect(await saved(id)).toEqual({ draft: 'my edit', status: 'needs_human' })

    h.postReply.mockResolvedValueOnce({ outcome: 'sent', messageId: 'msg-2' })
    await act(id, { action: 'approve' })
    expect(h.postReply.mock.calls.at(-1)?.[1]).toBe('my edit')
  })

  // A duplicate notice or a workaround is recorded as a reply, but its ticket
  // has no automatic answer on its assessment, unlike a scored AI answer.
  it.each(['approve', 'edit'])('never says the customer has no answer when the edit is refused again by %s after a duplicate notice', async (again) => {
    const id = await seed('posted')
    await recordAnswerLoopsReply(id, 'the draft', { messageId: 'auto-2' })
    await act(id, { action: 'edit', newDraft: 'my edit' })
    await act(id, { action: again, newDraft: 'my second edit' })
    expect(await saved(id)).toEqual({ draft: again === 'edit' ? 'my second edit' : 'my edit', status: 'needs_human' })
    expect(await client`SELECT message FROM notifications WHERE ticket_id = ${id}`).toHaveLength(0)
  })
})
