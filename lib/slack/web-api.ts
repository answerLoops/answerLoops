// Slack applies its rate limits per method, per workspace, per app, and answers
// a call over the limit with HTTP 429, `ratelimited`, and a Retry-After header
// in seconds.
const DEFAULT_RETRY_AFTER_MS = 10_000
const REQUEST_TIMEOUT_MS = 10_000

export interface SlackResponse {
  ok: boolean
  error?: string
  response_metadata?: { next_cursor?: string }
}

export interface SlackChannel {
  id: string
  name: string
  is_member: boolean
  num_members: number
}

/** How long Slack asks to wait, or `fallbackMs` when the header is missing or unusable. */
export function retryAfterMs(res: Response, fallbackMs = DEFAULT_RETRY_AFTER_MS): number {
  const header = res.headers?.get?.('retry-after')
  const seconds = header ? Number(header) : NaN
  return Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : fallbackMs
}

/**
 * Calls a Slack Web API method. The caller is a person looking at a spinner, so
 * nothing here outlasts `deadline` (ms since epoch):
 * - `ratelimited`: waits as long as Slack asks and tries again, unless that wait
 *   would end after the deadline.
 * - `out_of_time`: the deadline came before Slack answered, or before the call
 *   could start. Slack may still have done what was asked.
 * Any other network error rejects, like `fetch`.
 */
export async function slackApi<T extends SlackResponse>(
  botToken: string,
  method: string,
  params: Record<string, string>,
  deadline: number
): Promise<T> {
  for (;;) {
    const left = deadline - Date.now()
    if (left <= 0) return { ok: false, error: 'out_of_time' } as T

    const abort = new AbortController()
    const timer = setTimeout(() => abort.abort(new Error('Slack did not answer in time')), Math.min(left, REQUEST_TIMEOUT_MS))
    let res: Response
    let data: T | null
    try {
      res = await fetch(`https://slack.com/api/${method}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${botToken}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams(params),
        signal: abort.signal,
      })
      // A proxy in front of Slack can answer with an HTML error page.
      data = await res.json().catch((err) => {
        if (abort.signal.aborted) throw err
        return null
      }) as T | null
    } catch (err) {
      if (Date.now() >= deadline) return { ok: false, error: 'out_of_time' } as T
      throw err
    } finally {
      clearTimeout(timer)
    }
    if (res.status !== 429 && data?.error !== 'ratelimited') {
      return data ?? ({ ok: false, error: `http_${res.status}` } as T)
    }
    const waitMs = retryAfterMs(res)
    if (Date.now() + waitMs >= deadline) return { ok: false, error: 'ratelimited' } as T
    await new Promise((resolve) => setTimeout(resolve, waitMs))
  }
}

/**
 * Every public, unarchived channel in the workspace. A failed page fails the
 * whole call: a partial list looks complete to the person choosing channels.
 */
export async function listPublicChannels(
  botToken: string,
  deadline: number
): Promise<{ ok: true; channels: SlackChannel[] } | { ok: false; error: string }> {
  const channels = new Map<string, SlackChannel>()
  let cursor = ''
  do {
    const page = await slackApi<SlackResponse & { channels?: SlackChannel[] }>(
      botToken,
      'conversations.list',
      // 999 is the largest page Slack accepts. A page can come back shorter, or
      // empty, and still have a next one, so only the cursor says when to stop.
      { types: 'public_channel', exclude_archived: 'true', limit: '999', ...(cursor ? { cursor } : {}) },
      deadline
    )
    if (!page.ok) return { ok: false, error: page.error ?? 'slack_api_error' }
    for (const c of page.channels ?? []) channels.set(c.id, c)
    const next = page.response_metadata?.next_cursor ?? ''
    if (next && next === cursor) return { ok: false, error: 'slack_paging_error' }
    cursor = next
  } while (cursor)
  return { ok: true, channels: [...channels.values()] }
}
