import { MOCK_EXTERNALS } from '@/lib/mock-mode'
import { getIntegration } from '@/lib/db/queries/integrations'
import { logger } from '@/lib/logger'
import { failedWithStatus, REJECTED, sendInParts, sentAs, type SendResult } from '@/lib/channels/send-result'

const MOD = 'discord/send'

const DISCORD_API = 'https://discord.com/api/v10'

async function resolveToken(orgId: number): Promise<string | null> {
  const integration = await getIntegration(orgId, 'discord')
  return integration?.bot_token ?? process.env.DISCORD_TOKEN ?? null
}

/**
 * Posts `content` to a Discord channel or thread, split into Discord-sized
 * messages. With `replyToMessageId`, the first message is a reply to that
 * message, so it shows under the customer's question; if that message is gone
 * it is still posted, just not as a reply. `mentionRoleId` is the one role the
 * message may notify: the team's configured escalation role.
 */
export async function sendToChannel(
  channelId: string,
  content: string,
  orgId: number,
  replyToMessageId?: string,
  mentionRoleId?: string
): Promise<SendResult> {
  if (MOCK_EXTERNALS) {
    return sentAs(`mock-msg-${channelId}`)
  }

  const token = await resolveToken(orgId)
  if (!token) {
    logger.warn('no bot token — skipping send', { module: MOD, orgId })
    return REJECTED
  }

  // Discord refuses the whole message if a listed id is not numeric.
  const roles = mentionRoleId && /^\d{1,20}$/.test(mentionRoleId) ? [mentionRoleId] : []

  return sendInParts(splitMessage(content), async (chunk, i) => {
    // Of the mentions in the text only the listed role notifies; the reply's own ping to the asker stays on.
    const message: Record<string, unknown> = { content: chunk, allowed_mentions: { parse: [], ...(roles.length ? { roles } : {}), replied_user: true } }
    if (i === 0 && replyToMessageId) message.message_reference = { message_id: replyToMessageId, fail_if_not_exists: false }
    const res = await fetch(`${DISCORD_API}/channels/${channelId}/messages`, {
      method: 'POST',
      headers: {
        Authorization: `Bot ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(message),
      signal: AbortSignal.timeout(10_000),
    })

    if (!res.ok) {
      const body = await res.text().catch(() => '')
      logger.error('failed to send message', { module: MOD, channelId, orgId, status: res.status, body })
      return failedWithStatus(res.status)
    }

    const data = await res.json() as { id?: string }
    return sentAs(data.id)
  }, { module: MOD, channelId, orgId })
}

function splitMessage(content: string, maxLen = 1990): string[] {
  if (content.length <= maxLen) return [content]
  const chunks: string[] = []
  let remaining = content
  while (remaining.length > maxLen) {
    const splitAt = remaining.lastIndexOf('\n', maxLen) || maxLen
    chunks.push(remaining.slice(0, splitAt))
    remaining = remaining.slice(splitAt)
  }
  if (remaining) chunks.push(remaining)
  return chunks
}
