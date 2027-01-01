import { describe, expect, it } from 'vitest'
import { conversationUrl } from '@/lib/tickets/conversation-url'
import type { Ticket } from '@/types'

const telegram = (chatId: string) =>
  conversationUrl({ source_platform: 'telegram', source_channel_id: chatId, source_message_id: `telegram:${chatId}:9` } as Ticket, null)

describe('conversationUrl for Telegram', () => {
  it('links to a message in a supergroup', () => {
    expect(telegram('-1001234567890')).toBe('https://t.me/c/1234567890/9')
  })

  it.each([['a private chat', '555100123'], ['a basic group', '-4567']])('gives no link for %s, which has none', (_, chatId) => {
    expect(telegram(chatId)).toBeNull()
  })
})
