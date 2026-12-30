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
export const JOIN_BUDGET_MS = 40_000
// Reading the list only saves joins, so it can't be allowed to use up the time for them.
const LIST_BUDGET_MS = 10_000

// Not joined yet, and nothing is wrong with the channel: Slack asked us to slow
// down, or it was slow itself and the budget ran out.
const STILL_WAITING = new Set(['ratelimited', 'out_of_time'])

// Checked on a real workspace: for a private channel conversations.join answers
// this once the bot has been invited, and `channel_not_found` before that.
const ALREADY_IN_PRIVATE = 'method_not_supported_for_channel_type'
// Ours, not Slack's: `missing_scope` from conversations.join is about joining.
const CANNOT_READ_PRIVATE = 'cannot_read_private'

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
  // Set when the budget is gone, or will be before the rate limit clears. Both
  // hold for every channel, so the rest are reported without asking Slack again.
  let stopped: string | undefined

  async function worker() {
    for (let channelId = queue.shift(); channelId !== undefined; channelId = queue.shift()) {
      if (stopped) {
        failed.push({ channelId, error: stopped })
        continue
      }
      try {
        const data = await slackApi(botToken, 'conversations.join', { channel: channelId }, deadline)
        if (data.ok) continue
        const error = data.error ?? 'unknown_error'
        if (error === ALREADY_IN_PRIVATE) {
          if (await cannotRead(botToken, channelId, deadline)) failed.push({ channelId, error: CANNOT_READ_PRIVATE })
          continue
        }
        if (STILL_WAITING.has(error)) stopped ??= error
        failed.push({ channelId, error })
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
  const list = await listPublicChannels(botToken, Math.min(deadline, Date.now() + LIST_BUDGET_MS)).catch(() => null)
  if (!list?.ok) return channelIds
  const joined = new Set(list.channels.filter((c) => c.is_member).map((c) => c.id))
  return channelIds.filter((id) => !joined.has(id))
}

// Being in a private channel isn't enough to read it: that takes the
// groups:history scope, which channels:history doesn't cover.
async function cannotRead(botToken: string, channelId: string, deadline: number): Promise<boolean> {
  const page = await slackApi(botToken, 'conversations.history', { channel: channelId, limit: '1' }, deadline).catch(() => null)
  return page?.error === 'missing_scope'
}

/** What to tell the admin after a save, or undefined when there is nothing left to do. */
export function joinWarning(total: number, failed: FailedJoin[]): string | undefined {
  if (failed.length === 0) return undefined
  const byError = (...errors: string[]) => failed.filter((f) => errors.includes(f.error))
  const list = (rows: FailedJoin[]) => rows.map((f) => f.channelId).join(', ')

  const waiting = byError(...STILL_WAITING)
  const notFound = byError('channel_not_found')
  const unreadable = byError(CANNOT_READ_PRIVATE)
  const dropped = byError('network_error')
  const known = new Set([...waiting, ...notFound, ...unreadable, ...dropped])
  const refused = failed.filter((f) => !known.has(f))

  const parts = [`The bot is in ${total - failed.length + unreadable.length} of ${total} selected channels.`]
  if (waiting.length > 0) {
    const why = waiting.some((f) => f.error === 'ratelimited') ? 'Slack limits how fast a bot can join' : 'Slack was slow to answer'
    parts.push(`${why}, so ${waiting.length} still ${waiting.length === 1 ? 'has' : 'have'} to wait. Save again in a few minutes to finish.`)
  }
  if (dropped.length > 0) {
    parts.push(`The connection to Slack dropped for ${dropped.length}. Save again to retry: ${list(dropped)}.`)
  }
  if (notFound.length > 0) {
    parts.push(`Slack couldn't find these for the bot. If a channel is private, invite the bot in Slack (Channel → Integrations → Add apps), then save again: ${list(notFound)}.`)
  }
  if (unreadable.length > 0) {
    parts.push(`The bot is in these private channels but can't read them, because the Slack app doesn't have the groups:history scope: ${list(unreadable)}.`)
  }
  if (refused.length > 0) {
    parts.push(`Slack refused these: ${refused.map((f) => `${f.channelId} (${f.error})`).join(', ')}.`)
  }
  return parts.join(' ')
}
