import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Discord's send (lib/discord/send.ts) with a reply target: the first message
 * is a reply to the customer's message, later chunks of a long answer are
 * plain messages, and a deleted original never stops the answer posting.
 */

vi.mock('@/lib/mock-mode', () => ({ MOCK_EXTERNALS: false }))
vi.mock('@/lib/db/queries/integrations', () => ({ getIntegration: async () => ({ bot_token: 'bot-token' }) }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))

const fetchMock = vi.fn(async () => new Response(JSON.stringify({ id: 'm1' }), { status: 200 }))

beforeEach(() => {
  fetchMock.mockClear()
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => vi.unstubAllGlobals())

const bodies = () => fetchMock.mock.calls.map((c) => JSON.parse(((c as unknown[])[1] as RequestInit).body as string))

describe('sendToChannel with a reply target', () => {
  it('sends the answer as a reply to the customer’s message, still posting if that message is gone', async () => {
    const { sendToChannel } = await import('@/lib/discord/send')
    await sendToChannel('111', 'Here is the answer.', 3, '999')
    expect(bodies()).toEqual([
      {
        content: 'Here is the answer.',
        allowed_mentions: { parse: [], replied_user: true },
        message_reference: { message_id: '999', fail_if_not_exists: false },
      },
    ])
  })

  it('makes only the first part of a long answer the reply', async () => {
    const { sendToChannel } = await import('@/lib/discord/send')
    await sendToChannel('111', 'x'.repeat(4500), 3, '999')
    const sent = bodies()
    expect(sent.length).toBeGreaterThan(1)
    expect(sent[0].message_reference).toEqual({ message_id: '999', fail_if_not_exists: false })
    for (const later of sent.slice(1)) expect(later.message_reference).toBeUndefined()
  })

  it('sends a plain message without a reply target', async () => {
    const { sendToChannel } = await import('@/lib/discord/send')
    await sendToChannel('222', 'In the thread.', 3)
    expect(bodies()).toEqual([{ content: 'In the thread.', allowed_mentions: { parse: [], replied_user: true } }])
  })
})

describe('sendToChannel mentions', () => {
  it('lets no mention in the text notify anyone, on every part of a long answer', async () => {
    const { sendToChannel } = await import('@/lib/discord/send')
    await sendToChannel('333', `@everyone <@&123456> <@789> ${'x'.repeat(4500)}`, 3, '999')
    const sent = bodies()
    expect(sent.length).toBeGreaterThan(1)
    for (const body of sent) expect(body.allowed_mentions.parse).toEqual([])
  })
})
