/**
 * Telegram message ids are only unique within one chat, so tickets created
 * from Telegram store `telegram:<chatId>:<messageId>` as their
 * source_message_id. Tickets created before this format existed hold the bare
 * message id; dedupe checks both forms.
 */
export function telegramSourceMessageId(chatId: string | number, messageId: string | number): string {
  return `telegram:${chatId}:${messageId}`
}

/** The bare Telegram message id from either the namespaced or the legacy stored form. */
export function telegramMessageIdFromSource(sourceMessageId: string): string {
  if (!sourceMessageId.startsWith('telegram:')) return sourceMessageId
  const idx = sourceMessageId.lastIndexOf(':')
  return sourceMessageId.slice(idx + 1)
}

/**
 * Where a reply goes for a Telegram ticket. The destination handed to the
 * reply path is the ticket's thread when it has one, else its chat. A thread
 * is the namespaced message the conversation hangs off
 * (`telegram:<chatId>:<messageId>`), which is not a chat id Telegram accepts:
 * the reply goes to that chat, as a reply to that message. A plain value is
 * already the chat.
 */
export function telegramReplyTarget(destination: string): { chatId: string; replyToMessageId?: string } {
  if (!destination.startsWith('telegram:')) return { chatId: destination }
  const last = destination.lastIndexOf(':')
  const chatId = destination.slice('telegram:'.length, last)
  const messageId = destination.slice(last + 1)
  if (!chatId || !/^\d+$/.test(messageId)) return { chatId: destination }
  return { chatId, replyToMessageId: messageId }
}
