import { logger } from '@/lib/logger'
import { listPublicChannels, slackApi } from '@/lib/slack/web-api'

// Slack never auto-adds a bot to a channel just because a scope was granted
// — a bot has to explicitly call conversations.join (requires the
// channels:join scope). Without this, picking a channel in Settings saved cleanly
// but left the bot outside it every time: the poller's conversations.history
// calls failed with not_in_channel, silently, server-side only, forever —
// the exact "looks configured, does nothing" failure mode this project
// explicitly doesn't want. Private channels can't be auto-joined by a bot
// at all (a hard Slack platform limit, not something to work around) — those
// still need a human /invite, so a failure there is reported, not retried.
//
// Slack lets a burst of joins through and then holds the app to about one a
// second, so a large selection can't always finish while someone waits for
// Save. Channels the bot is already in are skipped, so saving again spends the
// allowance only on the ones that are left.
const JOIN_CONCURRENCY = 5
const JOIN_BUDGET_MS = 40_000

export interface FailedJoin {
  channelId: string
  error: string
}

export async function joinSlackChannels(
  botToken: string,
  channelIds: string[]
): Promise<{ failed: FailedJoin[] }> {
  const deadline = Date.now() + JOIN_BUDGET_MS
  const failed: FailedJoin[] = []
  const queue = [...new Set(await withoutJoined(botToken, channelIds, deadline))]
  // The limit is per workspace: once it outlasts the budget for one channel, it
  // does for the rest, so they are reported without asking Slack again.
  let outOfTime = false

  async function worker() {
    for (let channelId = queue.shift(); channelId !== undefined; channelId = queue.shift()) {
      if (outOfTime) {
        failed.push({ channelId, error: 'ratelimited' })
        continue
      }
      try {
        const data = await slackApi(botToken, 'conversations.join', { channel: channelId }, deadline)
        if (data.error === 'ratelimited') outOfTime = true
        if (!data.ok) failed.push({ channelId, error: data.error ?? 'unknown_error' })
      } catch (err) {
        logger.warn('Slack conversations.join request failed', { module: 'slack/join-channels', channelId, error: err })
        failed.push({ channelId, error: 'network_error' })
      }
    }
  }
  await Promise.all(Array.from({ length: JOIN_CONCURRENCY }, worker))

  if (failed.length > 0) {
    const byError: Record<string, number> = {}
    for (const f of failed) byError[f.error] = (byError[f.error] ?? 0) + 1
    logger.warn('Slack conversations.join failed', { module: 'slack/join-channels', channels: channelIds.length, byError })
  }
  return { failed }
}

// A small selection just joins: one list call saves nothing there. If the list
// can't be read, joining everything is still correct, only slower.
async function withoutJoined(botToken: string, channelIds: string[], deadline: number): Promise<string[]> {
  if (channelIds.length <= JOIN_CONCURRENCY) return channelIds
  const list = await listPublicChannels(botToken, deadline).catch(() => null)
  if (!list?.ok) return channelIds
  const joined = new Set(list.channels.filter((c) => c.is_member).map((c) => c.id))
  return channelIds.filter((id) => !joined.has(id))
}

// What conversations.join answers for a channel the bot can't let itself into.
const NEEDS_INVITE = new Set(['channel_not_found', 'method_not_supported_for_channel_type'])

/** What to tell the admin after a save, or undefined when the bot is in every channel. */
export function joinWarning(total: number, failed: FailedJoin[]): string | undefined {
  if (failed.length === 0) return undefined
  const invite = failed.filter((f) => NEEDS_INVITE.has(f.error))
  const limited = failed.filter((f) => f.error === 'ratelimited')
  const other = failed.filter((f) => !NEEDS_INVITE.has(f.error) && f.error !== 'ratelimited')

  const parts = [`The bot is in ${total - failed.length} of ${total} selected channels.`]
  if (limited.length > 0) {
    parts.push(`Slack limits how fast a bot can join, so ${limited.length} still have to wait. Save again in a few minutes to finish.`)
  }
  if (invite.length > 0) {
    parts.push(`Private channels need a manual invite in Slack (Channel → Integrations → Add apps): ${invite.map((f) => f.channelId).join(', ')}.`)
  }
  if (other.length > 0) {
    parts.push(`Slack refused these: ${other.map((f) => `${f.channelId} (${f.error})`).join(', ')}.`)
  }
  return parts.join(' ')
}
