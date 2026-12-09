import { describe, expect, it, vi } from 'vitest'
import type { ChatInputCommandInteraction } from 'discord.js'

/**
 * /ask and /summarize post text a model wrote, and the person who asked can
 * steer that text. The reply must be sent with no allowed mention types so an
 * `@everyone` or role ping in it shows as plain text and notifies nobody.
 */

vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('../../lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))

const cfg = { targetUrl: 'https://app.test', botSecret: 'secret' }

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200 })
}

function fakeInteraction(overrides: Record<string, unknown> = {}) {
  const editReply = vi.fn(async () => undefined)
  const interaction = {
    options: { getString: () => 'How do I reset my password?', getInteger: () => null },
    channelId: 'c1',
    guildId: 'g1',
    deferReply: vi.fn(async () => undefined),
    editReply,
    channel: {
      messages: {
        fetch: async () => {
          const m = { author: { bot: false, username: 'sam' }, content: 'hello', createdTimestamp: 1 }
          return new Map([['1', m]]) as unknown as Map<string, typeof m> & { filter: unknown }
        },
      },
    },
    ...overrides,
  } as unknown as ChatInputCommandInteraction
  return { interaction, editReply }
}

describe('Discord slash replies suppress mentions', () => {
  it('/ask sends the answer with no allowed mention types', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ answer: '@everyone <@&42> see the guide' })))
    const { handleAsk } = await import('../../bot/slash')
    const { interaction, editReply } = fakeInteraction()

    await handleAsk(interaction, cfg)

    expect(editReply).toHaveBeenCalledTimes(1)
    expect(editReply).toHaveBeenCalledWith({
      content: '@everyone <@&42> see the guide',
      allowedMentions: { parse: [] },
    })
    vi.unstubAllGlobals()
  })

  it('/summarize sends the summary with no allowed mention types', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ summary: '@here the team agreed' })))
    const { handleSummarize } = await import('../../bot/slash')
    // A real Collection has filter/sort/map; give the handler one with the same shape.
    const { Collection } = await import('discord.js')
    const msgs = new Collection<string, unknown>([['1', { author: { bot: false, username: 'sam' }, content: 'hello', createdTimestamp: 1 }]])
    const { interaction, editReply } = fakeInteraction({
      channel: { messages: { fetch: async () => msgs } },
    })

    await handleSummarize(interaction, cfg)

    expect(editReply).toHaveBeenCalledTimes(1)
    const [reply] = editReply.mock.calls[0] as unknown as [{ content: string; allowedMentions: unknown }]
    expect(reply.content).toContain('@here the team agreed')
    expect(reply.allowedMentions).toEqual({ parse: [] })
    vi.unstubAllGlobals()
  })
})
