import { afterEach, describe, expect, it, vi } from 'vitest'
import { REACTION_FOOTER } from '@/lib/channels/split-reply'
import { sendToSlackChannel } from '@/lib/slack/send'
import { sendToTelegramChat } from '@/lib/telegram/send'

vi.mock('@/lib/mock-mode', () => ({ MOCK_EXTERNALS: false }))
vi.mock('@/lib/db/queries/integrations', () => ({
  getIntegration: async () => ({ enabled: 1, bot_token: 'test' }),
}))

afterEach(() => {
  vi.unstubAllGlobals()
})

function capturePosts() {
  const posts: unknown[] = []
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    posts.push(JSON.parse(String(init.body)))
    const id = posts.length
    return Response.json({ ok: true, ts: String(id), result: { message_id: id } })
  })
  return posts
}

describe('sending a split reply', () => {
  it('keeps both Slack posts in the same thread with feedback on the last one', async () => {
    const posts = capturePosts()
    const prefix = 'x'.repeat(2990 - REACTION_FOOTER.length - 1)
    await sendToSlackChannel('C123', prefix + '&' + REACTION_FOOTER, 3, '123.456')

    expect(posts).toEqual([
      { channel: 'C123', thread_ts: '123.456', text: prefix },
      { channel: 'C123', thread_ts: '123.456', text: '&amp;' + REACTION_FOOTER },
    ])
  })

  it('only sets the reply target on the first Telegram post', async () => {
    const posts = capturePosts()
    const prefix = 'x'.repeat(3999)
    await sendToTelegramChat('-100123', prefix + '👩‍💻 tail', 3, '45')

    expect(posts).toEqual([
      { chat_id: '-100123', text: prefix, parse_mode: 'Markdown', reply_to_message_id: 45 },
      { chat_id: '-100123', text: '👩‍💻 tail', parse_mode: 'Markdown' },
    ])
  })

  it('does not send an empty post on either channel', async () => {
    const posts = capturePosts()
    await sendToSlackChannel('C123', '', 3)
    await sendToTelegramChat('-100123', '  ', 3)
    expect(posts).toEqual([])
  })
})
