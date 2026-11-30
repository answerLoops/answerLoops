import { logger } from '../lib/logger'

const MOD = 'bot/handlers'

type Vote = 'up' | 'down'

// 👍/👎 emojis the bot treats as feedback votes on an AI answer.
const VOTE_EMOJI: Record<string, Vote> = {
  '👍': 'up',
  '👎': 'down',
}

export function voteFromEmoji(name: string | null | undefined): Vote | null {
  return (name && VOTE_EMOJI[name]) || null
}

export interface BotConfig {
  targetUrl: string
  botSecret: string
  channelIds: string[]
}

export type FetchLike = (url: string, init: RequestInit) => Promise<{
  ok: boolean
  status: number
  text(): Promise<string>
  json(): Promise<unknown>
}>

interface IncomingChannel {
  isThread(): boolean
  parentId: string | null
}

export interface IncomingMessage {
  id: string
  content: string
  channelId: string
  guildId: string | null
  author: { bot: boolean; id: string; username: string }
  channel: IncomingChannel
}

export interface IncomingReaction {
  partial: boolean
  emoji: { name: string | null }
  message: { id: string }
  fetch(): Promise<unknown>
}

interface ReactingUser {
  bot: boolean
  id: string
}

/** A message is monitored when it (or its thread parent) is a watched channel. */
function isMonitored(message: IncomingMessage, channelIds: string[]): boolean {
  const parentId = message.channel.isThread() ? message.channel.parentId : null
  return channelIds.includes(message.channelId) || (parentId != null && channelIds.includes(parentId))
}

/**
 * The credential the bot forwards a connected server's traffic with.
 *
 * A server's org is decided by its discord_guilds row; the credential must
 * belong to that same org. The org's own secret (from its integrations row)
 * is the only credential that does. The platform-wide BOT_SECRET identifies
 * the default org, so it is only a valid fallback when the server belongs to
 * the default org itself (single-org, env-configured deployments). For any
 * other org with no secret on file, return null: the server is not usable
 * until the org reconnects, and its traffic must not be forwarded.
 */
export function resolveGuildBotSecret(input: {
  guildOrgId: number
  orgBotSecret: string | null | undefined
  envBotSecret: string | null | undefined
  defaultOrgId: number
}): string | null {
  if (input.orgBotSecret) return input.orgBotSecret
  if (input.guildOrgId === input.defaultOrgId && input.envBotSecret) return input.envBotSecret
  return null
}

/**
 * The app address and credential a slash command is sent with, or null when
 * the command must not run.
 *
 * Commands only run inside a server. A server connected to an org runs with
 * that org's own config. A server with no connection row runs with the
 * default config only when the command was used in one of the channels that
 * config monitors (single-org installs configured from environment
 * variables) — the same rule that decides whether its messages are forwarded.
 */
export function resolveSlashConfig(input: {
  guildId: string | null
  channelId: string
  parentChannelId: string | null
  orgCfg: { config: BotConfig; orgId: number } | null
  fallback: BotConfig
}): { targetUrl: string; botSecret: string } | null {
  if (!input.guildId) return null
  if (input.orgCfg) {
    const { targetUrl, botSecret } = input.orgCfg.config
    return botSecret ? { targetUrl, botSecret } : null
  }
  const { targetUrl, botSecret, channelIds } = input.fallback
  if (!botSecret) return null
  const monitored = channelIds.includes(input.channelId)
    || (input.parentChannelId !== null && channelIds.includes(input.parentChannelId))
  return monitored ? { targetUrl, botSecret } : null
}

/** Whether a message should be forwarded to ingest at all. */
function shouldForward(message: IncomingMessage, channelIds: string[]): boolean {
  if (message.author.bot) return false
  if (!isMonitored(message, channelIds)) return false
  // Skip very short messages (likely reactions or quick replies).
  if (message.content.trim().length < 10) return false
  return true
}

/** The /api/ingest body for a message; threads forward under their parent channel. */
function buildIngestPayload(message: IncomingMessage) {
  const isThread = message.channel.isThread()
  return {
    message_id: message.id,
    content: message.content,
    author_id: message.author.id,
    author_name: message.author.username,
    guild_id: message.guildId ?? undefined,
    channel_id: isThread ? message.channel.parentId ?? message.channelId : message.channelId,
    thread_id: isThread ? message.channelId : undefined,
  }
}

const authHeaders = (secret: string) => ({
  'Content-Type': 'application/json',
  Authorization: `Bearer ${secret}`,
})

interface ForwardResult {
  forwarded: boolean
  ok?: boolean
  data?: { ok: boolean; ticket_id?: number; duplicate?: boolean; appended?: boolean; ignored?: boolean }
}

/** Forward a community message to /api/ingest. No-ops for filtered messages. */
export async function forwardMessage(
  message: IncomingMessage,
  cfg: BotConfig,
  fetchImpl: FetchLike = fetch as unknown as FetchLike
): Promise<ForwardResult> {
  if (!cfg.botSecret) return { forwarded: false }
  if (!shouldForward(message, cfg.channelIds)) return { forwarded: false }

  try {
    const res = await fetchImpl(`${cfg.targetUrl}/api/ingest`, {
      method: 'POST',
      headers: authHeaders(cfg.botSecret),
      body: JSON.stringify(buildIngestPayload(message)),
    })
    if (!res.ok) {
      logger.error('ingest failed', { module: MOD, status: res.status, body: await res.text() })
      return { forwarded: true, ok: false }
    }
    const data = (await res.json()) as ForwardResult['data']
    return { forwarded: true, ok: true, data }
  } catch (err) {
    logger.error('failed to forward message', { module: MOD, error: err })
    return { forwarded: true, ok: false }
  }
}

/** Forward a 👍/👎 reaction to /api/feedback. No-ops for non-vote emojis and bots. */
export async function forwardReaction(
  reaction: IncomingReaction,
  user: ReactingUser,
  cfg: BotConfig,
  fetchImpl: FetchLike = fetch as unknown as FetchLike
): Promise<ForwardResult> {
  if (!cfg.botSecret) return { forwarded: false }
  if (user.bot) return { forwarded: false }

  const vote = voteFromEmoji(reaction.emoji.name)
  if (!vote) return { forwarded: false }

  // Partial reactions need a fetch to expose the message id.
  if (reaction.partial) {
    try {
      await reaction.fetch()
    } catch (err) {
      logger.error('failed to fetch partial reaction', { module: MOD, error: err })
      return { forwarded: false }
    }
  }

  try {
    const res = await fetchImpl(`${cfg.targetUrl}/api/feedback`, {
      method: 'POST',
      headers: authHeaders(cfg.botSecret),
      body: JSON.stringify({ message_id: reaction.message.id, vote, actor: user.id }),
    })
    if (!res.ok) {
      logger.error('feedback failed', { module: MOD, status: res.status, body: await res.text() })
      return { forwarded: true, ok: false }
    }
    const data = (await res.json()) as ForwardResult['data']
    return { forwarded: true, ok: true, data }
  } catch (err) {
    logger.error('failed to forward reaction', { module: MOD, error: err })
    return { forwarded: true, ok: false }
  }
}
