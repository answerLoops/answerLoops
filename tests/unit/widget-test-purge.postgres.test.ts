import { randomUUID } from 'node:crypto'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { getWidgetChatMemory } from '@/lib/ai/memory'
import { runMigrations } from '@/lib/db/migrate'
import { hardPurgeOrg } from '@/lib/db/queries/orgs'
import { createOwnDatabase, type OwnDatabase } from './helpers/pg-own-database'

const h = vi.hoisted(() => ({ getDb: vi.fn() }))
vi.mock('@/lib/db/drizzle', () => h)

// Chat memory lives in tables Mastra makes for itself, so the conversations here
// are written through the same memory the chat route uses, then the workspace is
// deleted on a real database.

const url = process.env.TEST_ACTIVITY_DATABASE_URL

describe.skipIf(!url)('deleting a workspace on PostgreSQL', () => {
  let own: OwnDatabase
  let client: postgres.Sql

  beforeAll(async () => {
    own = await createOwnDatabase(url!, `widget_test_purge_${randomUUID().replaceAll('-', '')}`)
    client = postgres(own.url, { max: 2, prepare: false, onnotice: () => {} })
    h.getDb.mockReturnValue(drizzle(client))
    vi.stubEnv('DATABASE_URL', own.url)
    await runMigrations()
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    await client?.end()
    await own?.drop()
  })

  const newOrg = async () => (await client<{ id: number }[]>`INSERT INTO orgs (name) VALUES ('Workspace') RETURNING id`)[0].id

  const talk = async (thread: string) => {
    const memory = getWidgetChatMemory()
    await memory.createThread({ threadId: thread, resourceId: thread })
    await memory.saveMessages({
      messages: [{ id: randomUUID(), threadId: thread, resourceId: thread, role: 'user', createdAt: new Date(), content: { format: 2, parts: [{ type: 'text', text: 'hello' }] } }],
    })
  }

  it('removes its visitor and test conversations, and nobody else\'s', async () => {
    const [gone, kept] = [await newOrg(), await newOrg()]
    for (const org of [gone, kept]) for (const kind of ['widget', 'widget-test']) await talk(`${kind}:${org}:visitor`)

    await hardPurgeOrg(gone)

    const theirs = [`widget-test:${kept}:visitor`, `widget:${kept}:visitor`]
    const threads = await client<{ id: string }[]>`SELECT id FROM mastra_threads`
    const messages = await client<{ thread_id: string }[]>`SELECT thread_id FROM mastra_messages`
    expect(threads.map((t) => t.id).sort()).toEqual(theirs)
    expect(messages.map((m) => m.thread_id).sort()).toEqual(theirs)
  }, 60_000)
})
