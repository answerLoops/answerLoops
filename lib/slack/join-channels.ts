import { logger } from '@/lib/logger'

// Slack never auto-adds a bot to a channel just because a scope was granted
// — a bot has to explicitly call conversations.join (requires the
// channels:join scope). Without this, picking a channel in Settings saved cleanly
// but left the bot outside it every time: the poller's conversations.history
// calls failed with not_in_channel, silently, server-side only, forever —
// the exact "looks configured, does nothing" failure mode this project
// explicitly doesn't want. Private channels can't be auto-joined by a bot
// at all (a hard Slack platform limit, not something to work around) — those
// still need a human /invite, so a failure there is reported, not retried.
export async function joinSlackChannels(
  botToken: string,
  channelIds: string[]
): Promise<{ failed: { channelId: string; error: string }[] }> {
  const failed: { channelId: string; error: string }[] = []

  await Promise.all(
    channelIds.map(async (channelId) => {
      try {
        const res = await fetch('https://slack.com/api/conversations.join', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${botToken}`,
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body: new URLSearchParams({ channel: channelId }),
          signal: AbortSignal.timeout(10_000),
        })
        const data = await res.json() as { ok: boolean; error?: string }
        if (!data.ok) {
          logger.warn('Slack conversations.join failed', { module: 'slack/join-channels', channelId, error: data.error })
          failed.push({ channelId, error: data.error ?? 'unknown_error' })
        }
      } catch (err) {
        logger.warn('Slack conversations.join request failed', { module: 'slack/join-channels', channelId, error: err })
        failed.push({ channelId, error: 'network_error' })
      }
    })
  )

  return { failed }
}
