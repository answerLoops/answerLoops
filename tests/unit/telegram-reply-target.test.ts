import { describe, expect, it } from 'vitest'
import { telegramReplyTarget } from '@/lib/telegram/message-id'

/**
 * Where a reply to a Telegram ticket goes: a ticket's thread is stored as
 * telegram:<chatId>:<messageId>, which is not a chat id Telegram accepts, so
 * the reply goes to that chat as a reply to that message.
 */
describe('telegramReplyTarget', () => {
  it('reads the chat and the message from a namespaced thread, including a group chat with a negative id', () => {
    expect(telegramReplyTarget('telegram:-1001234567890:45')).toEqual({ chatId: '-1001234567890', replyToMessageId: '45' })
    expect(telegramReplyTarget('telegram:987654:7')).toEqual({ chatId: '987654', replyToMessageId: '7' })
  })

  it('takes a plain value as the chat itself', () => {
    expect(telegramReplyTarget('-1001234567890')).toEqual({ chatId: '-1001234567890' })
    expect(telegramReplyTarget('987654')).toEqual({ chatId: '987654' })
  })

  it('never invents a reply target from something that is not a message id', () => {
    expect(telegramReplyTarget('telegram:-100:abc')).toEqual({ chatId: 'telegram:-100:abc' })
    expect(telegramReplyTarget('telegram::45')).toEqual({ chatId: 'telegram::45' })
  })
})
