import { sql } from 'drizzle-orm'
import { getDb } from '../db/drizzle'
import { getIntegration, parseChannelIds } from '../db/queries/integrations'
import { formatSlackMessageContent, type SlackMessageFile } from './attachment-lines'
import { isIgnoredSlackSubtype } from './message-filters'
import { getSlackPermalink } from './permalink'
import { getSlackDisplayName } from './user-info'
import { retryAfterMs } from './web-api'
import { logger } from '../logger'

const MOD = 'slack-poller'

const DEFAULT_INTERVAL_MS = parseInt(process.env.SLACK_POLL_INTERVAL_SECONDS ?? '60', 10) * 1000

interface SlackMessage {
  ts: string
  text?: string
  files?: SlackMessageFile[]
  user?: string
  bot_id?: string
  subtype?: string
  thread_ts?: string
}

// null means "never polled this channel before" — distinct from any real
// timestamp value, including the string '0'. Conflating the two used to
// mean a channel's very first successful poll had no floor at all, so
// conversations.history happily returned up to 100 pre-existing messages
// and ticketed every one of them — a brand-new customer connecting Slack
// would see their community's entire recent history flood in as "new"
// tickets. See pollChannel below for the fix: a first poll seeds the
// cursor to the newest message present right now and tickets nothing,
// exactly like Discord's gateway only ever seeing messages posted after
// the bot joins.
async function getCursor(orgId: number, channelId: string): Promise<string | null> {
  const db = getDb()
  const rows = await db.execute(
    sql`SELECT last_ts FROM slack_poll_cursors WHERE org_id = ${orgId} AND channel_id = ${channelId}`
  ) as unknown as { last_ts: string }[]
  return rows[0]?.last_ts ?? null
}

async function setCursor(orgId: number, channelId: string, ts: string): Promise<void> {
  const db = getDb()
  await db.execute(sql`
    INSERT INTO slack_poll_cursors (org_id, channel_id, last_ts, updated_at)
    VALUES (${orgId}, ${channelId}, ${ts}, now())
    ON CONFLICT (org_id, channel_id) DO UPDATE
      SET last_ts = EXCLUDED.last_ts, updated_at = now()
  `)
}

// conversations.history returns the newest messages in the (oldest, latest)
// window first and pages backwards in time, so a window holding more than one
// page can only be processed oldest-first once its last page has been read.
// 200 is the largest page size Slack recommends.
const HISTORY_PAGE_SIZE = 200

// Upper bound on history requests per channel per poll. A channel only needs
// more than one page when a large backlog built up (a busy channel, or ingest
// unavailable for a while), and walking an unbounded backlog every minute
// would burn through Slack's per-workspace rate limit. When the cap is hit the
// walk resumes on the next poll from where it stopped; see resumeBounds.
export const MAX_HISTORY_PAGES_PER_POLL = 5

// Used when Slack answers 429 without a usable Retry-After header.
const DEFAULT_RATE_LIMIT_BACKOFF_MS = 60_000

// /api/ingest statuses that mean "this message will never be accepted":
// schema validation (400), payload too large (413), unprocessable (422).
// Retrying them would block the channel behind one message forever, so the
// cursor moves past them. Every other failure (auth, platform mismatch, rate
// limit, server error, network) is treated as transient: the cursor stays put
// and the message is sent again on the next poll, which is safe because
// ingest deduplicates on message_id.
const PERMANENT_INGEST_STATUSES = new Set([400, 413, 422])

// Per channel, a stack of exclusive `latest` bounds for a backlog walk that
// hit MAX_HISTORY_PAGES_PER_POLL. Each entry is the oldest ts fetched by a
// capped walk, so everything newer than it has already been seen and the
// unread remainder lies between the stored cursor and that bound. The last
// entry is the lowest bound. Once the segment under it is fully ingested the
// entry is popped and the next poll works on the segment above it.
//
// This lives in memory on purpose: losing it (a restart) only means the next
// poll walks back down from the newest message again. Nothing is skipped,
// because the stored cursor never moves past a message that was not ingested.
const resumeBounds = new Map<string, string[]>()

// Earliest time (ms) the next conversations.history call may be made, per
// org. Slack applies its rate limits per method, per workspace, per app.
const rateLimitedUntil = new Map<number, number>()

/** Clears in-memory walk and backoff state. Exported for tests. */
export function resetSlackPollerState(): void {
  resumeBounds.clear()
  rateLimitedUntil.clear()
}

// Slack ts values are "<unix seconds>.<6 digit sequence>" strings. Comparing
// them as floats loses precision at 16 significant digits, so compare the
// whole-second and fractional parts separately as zero-padded digit strings.
export function compareSlackTs(a: string, b: string): number {
  const [aSec = '0', aFrac = ''] = a.split('.')
  const [bSec = '0', bFrac = ''] = b.split('.')
  const width = Math.max(aSec.length, bSec.length)
  const as = aSec.padStart(width, '0') + aFrac.padEnd(6, '0')
  const bs = bSec.padStart(width, '0') + bFrac.padEnd(6, '0')
  return as < bs ? -1 : as > bs ? 1 : 0
}

interface HistoryPage {
  messages: SlackMessage[]
  hasMore: boolean
  nextCursor: string | null
}

type HistoryResult =
  | { kind: 'ok'; page: HistoryPage }
  | { kind: 'rate_limited'; retryAfterMs: number }
  | { kind: 'error'; error: unknown }

async function fetchHistoryPage(
  botToken: string,
  channelId: string,
  params: { oldest?: string; latest?: string; cursor?: string; limit: number }
): Promise<HistoryResult> {
  const url = new URL('https://slack.com/api/conversations.history')
  url.searchParams.set('channel', channelId)
  url.searchParams.set('limit', String(params.limit))
  // oldest and latest are both exclusive (inclusive defaults to false).
  if (params.oldest) url.searchParams.set('oldest', params.oldest)
  if (params.latest) url.searchParams.set('latest', params.latest)
  if (params.cursor) url.searchParams.set('cursor', params.cursor)

  try {
    const res = await fetch(url.toString(), {
      headers: { Authorization: `Bearer ${botToken}` },
      signal: AbortSignal.timeout(10_000),
    })
    if (res.status === 429) {
      return { kind: 'rate_limited', retryAfterMs: retryAfterMs(res, DEFAULT_RATE_LIMIT_BACKOFF_MS) }
    }
    const data = await res.json() as {
      ok: boolean
      messages?: SlackMessage[]
      has_more?: boolean
      response_metadata?: { next_cursor?: string }
      error?: string
    }
    if (!data.ok) {
      if (data.error === 'ratelimited') return { kind: 'rate_limited', retryAfterMs: retryAfterMs(res, DEFAULT_RATE_LIMIT_BACKOFF_MS) }
      return { kind: 'error', error: data.error }
    }
    return {
      kind: 'ok',
      page: {
        messages: data.messages ?? [],
        hasMore: data.has_more === true,
        nextCursor: data.response_metadata?.next_cursor || null,
      },
    }
  } catch (err) {
    return { kind: 'error', error: err }
  }
}

function noteRateLimit(orgId: number, channelId: string, retryMs: number): void {
  rateLimitedUntil.set(orgId, Date.now() + retryMs)
  logger.warn('Slack conversations.history rate limited', { module: MOD, orgId, channelId, retryAfterMs: retryMs })
}

export async function pollChannel(
  orgId: number,
  channelId: string,
  botToken: string,
  botSecret: string,
  targetUrl: string
): Promise<void> {
  const until = rateLimitedUntil.get(orgId)
  if (until !== undefined) {
    if (Date.now() < until) return
    rateLimitedUntil.delete(orgId)
  }

  const key = `${orgId}:${channelId}`
  const cursor = await getCursor(orgId, channelId)

  if (cursor === null) {
    // Never backfill a channel's pre-existing history into tickets — only
    // messages posted after this point should ever be ingested, matching
    // Discord's gateway (which never sees anything older than the moment
    // the bot joined). No oldest bound: this request exists purely to find
    // the current newest ts. Slack returns newest-first, so [0] is the
    // newest; if the channel has no messages at all yet, seed to "now" in
    // Slack's ts format (unix seconds, fractional) so the next poll's oldest
    // bound is still meaningful.
    resumeBounds.delete(key)
    const result = await fetchHistoryPage(botToken, channelId, { limit: 1 })
    if (result.kind === 'rate_limited') return noteRateLimit(orgId, channelId, result.retryAfterMs)
    if (result.kind === 'error') {
      logger.warn('Slack conversations.history failed', { module: MOD, channelId, error: result.error })
      return
    }
    const seedTs = result.page.messages[0]?.ts ?? String(Date.now() / 1000)
    await setCursor(orgId, channelId, seedTs)
    logger.info('Slack first poll — cursor seeded, no history backfilled', { module: MOD, orgId, channelId })
    return
  }

  // A bound at or below the cursor has nothing left under it.
  const bounds = resumeBounds.get(key) ?? []
  while (bounds.length > 0 && compareSlackTs(bounds[bounds.length - 1], cursor) <= 0) bounds.pop()
  const latest = bounds[bounds.length - 1]

  // Walk the (cursor, latest) window page by page, newest to oldest, until
  // Slack says there is nothing older left in it.
  const seen = new Map<string, SlackMessage>()
  let pageCursor: string | undefined
  let complete = false
  let pages = 0
  while (pages < MAX_HISTORY_PAGES_PER_POLL) {
    const result = await fetchHistoryPage(botToken, channelId, {
      oldest: cursor,
      latest,
      cursor: pageCursor,
      limit: HISTORY_PAGE_SIZE,
    })
    if (result.kind === 'rate_limited') {
      noteRateLimit(orgId, channelId, result.retryAfterMs)
      break
    }
    if (result.kind === 'error') {
      logger.warn('Slack conversations.history failed', { module: MOD, channelId, error: result.error })
      break
    }
    pages++
    for (const m of result.page.messages) seen.set(m.ts, m)
    if (!result.page.hasMore) {
      complete = true
      break
    }
    if (!result.page.nextCursor) {
      // has_more without a cursor: treat like hitting the cap, so the rest
      // is read on the next poll below the oldest message seen so far.
      break
    }
    pageCursor = result.page.nextCursor
  }

  const rawMessages = [...seen.values()].sort((a, b) => compareSlackTs(a.ts, b.ts))

  if (!complete) {
    // The messages read so far are the newest part of the window; older
    // ones are still unread, so none of these can be ingested yet without
    // risking an out-of-order cursor that skips the unread ones. Remember
    // where this walk stopped so the next poll continues below it instead of
    // starting over from the top.
    const oldestSeen = rawMessages[0]?.ts
    if (oldestSeen) {
      resumeBounds.set(key, [...bounds, oldestSeen])
      logger.info('Slack poll backlog walk paused, resuming next poll', {
        module: MOD, orgId, channelId, pages, pendingBounds: bounds.length + 1,
      })
    }
    return
  }

  // Process oldest-first and advance the cursor only through the last
  // message that was handled. Messages the filter skips count as handled.
  let lastHandledTs: string | null = null
  let ingested = 0
  let stoppedOnFailure = false
  for (const m of rawMessages) {
    // Ignore bot messages plus genuine noise subtypes (edits, deletions,
    // channel-join announcements) — but NOT a real message that just
    // happens to carry a subtype, like `file_share` (an attached file).
    const { content, fileCount } = formatSlackMessageContent(m.text, m.files)
    const wanted = !m.bot_id && !isIgnoredSlackSubtype(m.subtype) && m.user && Boolean(content) && (fileCount > 0 || (m.text?.trim().length ?? 0) >= 10)
    if (wanted) {
      const outcome = await forwardToIngest(m, channelId, botToken, botSecret, targetUrl)
      if (outcome === 'transient') {
        stoppedOnFailure = true
        break
      }
      ingested++
    }
    lastHandledTs = m.ts
  }

  if (lastHandledTs !== null) {
    await setCursor(orgId, channelId, lastHandledTs)
  }

  if (!stoppedOnFailure) {
    // The segment under the lowest bound is done; the next poll moves up to
    // the segment above it (or to the newest messages when none remain).
    if (bounds.length > 0) {
      bounds.pop()
      if (bounds.length > 0) resumeBounds.set(key, bounds)
      else resumeBounds.delete(key)
    } else {
      resumeBounds.delete(key)
    }
  }

  if (rawMessages.length > 0) {
    logger.info('Slack poll complete', {
      module: MOD, orgId, channelId, newMessages: ingested, pages, stoppedOnFailure,
    })
  }
}

type IngestOutcome = 'ok' | 'rejected' | 'transient'

async function forwardToIngest(
  msg: SlackMessage,
  channelId: string,
  botToken: string,
  botSecret: string,
  targetUrl: string
): Promise<IngestOutcome> {
  const { content } = formatSlackMessageContent(msg.text, msg.files)
  try {
    // Resolved best-effort — a failed lookup must never block ticket
    // creation, so getSlackPermalink/getSlackDisplayName already swallow
    // their own errors and return null rather than throwing.
    const sourceUrl = await getSlackPermalink(botToken, channelId, msg.ts)
    const displayName = await getSlackDisplayName(botToken, msg.user!)

    // Forward over HTTP to the app's /api/ingest, exactly like Discord's
    // forwardMessage — never call processCommunityMessage directly from
    // the bot process. Its pipeline uses next/server's after(), which
    // throws "called outside a request scope" anywhere other than a real
    // Next.js request — the bot is a plain Node process with no Next.js
    // runtime at all. Found live: every polled Slack message got a ticket
    // created (the part before after()) but the entire background job —
    // notifications, embeddings, duplicate detection, and critically the
    // AI agent draft/deflect step — silently never ran, for every single
    // self-hosted or force-polling org.
    const res = await fetch(`${targetUrl}/api/ingest`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${botSecret}`,
      },
      body: JSON.stringify({
        message_id: msg.ts,
        content,
        author_id: msg.user!,
        author_name: displayName ?? msg.user!,
        channel_id: channelId,
        thread_id: msg.thread_ts,
        platform: 'slack',
        source_url: sourceUrl ?? undefined,
      }),
      signal: AbortSignal.timeout(10_000),
    })
    if (res.ok) return 'ok'
    if (PERMANENT_INGEST_STATUSES.has(res.status)) {
      logger.warn('ingest rejected polled Slack message, skipping it', { module: MOD, ts: msg.ts, status: res.status })
      return 'rejected'
    }
    logger.warn('ingest failed for polled Slack message, will retry next poll', { module: MOD, ts: msg.ts, status: res.status })
    return 'transient'
  } catch (err) {
    logger.warn('failed to process polled Slack message, will retry next poll', { module: MOD, ts: msg.ts, error: err })
    return 'transient'
  }
}

async function pollOrg(orgId: number): Promise<void> {
  const integration = await getIntegration(orgId, 'slack').catch(() => null)
  if (!integration?.bot_token || !integration.bot_secret || integration.enabled !== 1) return

  const channelIds = parseChannelIds(integration)
  if (channelIds.length === 0) return

  const targetUrl = process.env.BOT_TARGET_URL ?? 'http://localhost:3000'

  await Promise.allSettled(
    channelIds.map((id) => pollChannel(orgId, id, integration.bot_token!, integration.bot_secret!, targetUrl))
  )
}

// Active org IDs to poll. Updated when config_changed fires.
let activeOrgIds: number[] = []
let timer: ReturnType<typeof setTimeout> | null = null
let running = false

async function tick(): Promise<void> {
  if (running) return
  running = true
  try {
    await Promise.allSettled(activeOrgIds.map(pollOrg))
  } finally {
    running = false
  }
}

function schedule(): void {
  timer = setTimeout(async () => {
    await tick().catch((err) => logger.warn('slack poll tick error', { module: MOD, error: err }))
    schedule()
  }, DEFAULT_INTERVAL_MS)
}

export function startSlackPoller(orgIds: number[]): void {
  activeOrgIds = orgIds
  if (timer !== null) return   // already running — just updated the org list
  logger.info('Slack poller started', { module: MOD, intervalMs: DEFAULT_INTERVAL_MS, orgs: orgIds })
  // Run immediately on first start, then on interval
  tick()
    .catch((err) => logger.warn('slack poll initial tick error', { module: MOD, error: err }))
    .finally(schedule)
}

export function reloadSlackPoller(orgIds: number[]): void {
  activeOrgIds = orgIds
  logger.info('Slack poller org list updated', { module: MOD, orgs: orgIds })
}

export function stopSlackPoller(): void {
  if (timer !== null) {
    clearTimeout(timer)
    timer = null
  }
  logger.info('Slack poller stopped', { module: MOD })
}
