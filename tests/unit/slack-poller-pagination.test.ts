import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// The Slack poller used to read conversations.history with only `oldest` and
// limit=100, then advance the stored cursor to the newest message it saw no
// matter what happened to each message on its way to /api/ingest. Two ways to
// lose messages for good:
//
//   1. Slack returns the NEWEST messages in the window first and pages
//      backwards. With more than one page of messages between polls, only the
//      newest page was read and the cursor jumped past everything older.
//   2. A message that /api/ingest failed to take (server error, timeout,
//      rate limit) was never retried, because the cursor moved past it anyway.
//
// These tests drive pollChannel against a fake Slack channel that implements
// the real paging semantics (newest-first, exclusive oldest/latest bounds,
// cursor pagination with has_more), a stateful cursor table, and a scriptable
// /api/ingest.

const { db } = vi.hoisted(() => ({
  db: { cursor: null as string | null, writes: [] as string[] },
}))

vi.mock('@/lib/db/drizzle', async () => {
  const { drizzle } = await import('drizzle-orm/pg-proxy')
  const fakeDb = drizzle(async (sql: string, params: unknown[]) => {
    const stmt = sql.trim().toLowerCase()
    if (stmt.startsWith('select')) {
      return { rows: db.cursor === null ? [] : [{ last_ts: db.cursor }] }
    }
    if (stmt.startsWith('insert')) {
      const ts = params.find((p) => typeof p === 'string' && /^\d+\.\d+$/.test(p)) as string
      db.cursor = ts
      db.writes.push(ts)
    }
    return { rows: [] }
  })
  return { getDb: () => fakeDb }
})

import { pollChannel, resetSlackPollerState, compareSlackTs, MAX_HISTORY_PAGES_PER_POLL } from '@/lib/slack/poller'

type Msg = { ts: string; text?: string; user?: string; bot_id?: string; subtype?: string; files?: Array<{ name?: string; permalink?: string } | null> }

function tsFor(i: number): string {
  return `${1700000000 + i}.000100`
}

function makeMessages(count: number, start = 1): Msg[] {
  return Array.from({ length: count }, (_, k) => ({
    ts: tsFor(start + k),
    text: `community question number ${start + k}`,
    user: 'U1',
  }))
}

// Fake channel. `channel` is kept oldest-first; responses are newest-first.
let channel: Msg[] = []
let historyCalls: URL[] = []
let ingestSent: string[] = []
let ingestedPayloads: Array<{ message_id: string; content: string }> = []
let ingestStatus: (ts: string) => number | 'throw' = () => 200
let historyOverride: ((url: URL) => Response | undefined) | null = null

function historyResponse(url: URL): Response {
  const oldest = url.searchParams.get('oldest')
  const latest = url.searchParams.get('latest')
  const limit = Number(url.searchParams.get('limit') ?? '100')
  const offset = Number(url.searchParams.get('cursor') ?? '0')
  const inWindow = channel
    .filter((m) => (oldest === null || compareSlackTs(m.ts, oldest) > 0) && (latest === null || compareSlackTs(m.ts, latest) < 0))
    .reverse()
  const page = inWindow.slice(offset, offset + limit)
  const hasMore = offset + limit < inWindow.length
  return {
    ok: true,
    status: 200,
    headers: new Headers(),
    json: async () => ({
      ok: true,
      messages: page,
      has_more: hasMore,
      response_metadata: { next_cursor: hasMore ? String(offset + limit) : '' },
    }),
  } as unknown as Response
}

function jsonResponse(status: number, body: unknown = {}): Response {
  return { ok: status >= 200 && status < 300, status, headers: new Headers(), json: async () => body } as unknown as Response
}

beforeEach(() => {
  db.cursor = null
  db.writes = []
  channel = []
  historyCalls = []
  ingestSent = []
  ingestedPayloads = []
  ingestStatus = () => 200
  historyOverride = null
  resetSlackPollerState()
  global.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input))
    if (url.pathname === '/api/ingest') {
      const body = JSON.parse(String(init!.body)) as { message_id: string; content: string }
      const status = ingestStatus(body.message_id)
      if (status === 'throw') throw new Error('connect ECONNREFUSED')
      ingestSent.push(body.message_id)
      ingestedPayloads.push({ message_id: body.message_id, content: body.content })
      return jsonResponse(status)
    }
    if (url.pathname === '/api/conversations.history') {
      historyCalls.push(url)
      return historyOverride?.(url) ?? historyResponse(url)
    }
    // chat.getPermalink / users.info: best-effort lookups, fine to fail.
    return jsonResponse(200, { ok: false })
  }) as typeof fetch
})

afterEach(() => {
  vi.restoreAllMocks()
})

async function poll() {
  await pollChannel(3, 'C123', 'xoxb-test', 'bot-secret', 'http://app:3000')
}

describe('pollChannel pages through the whole window', () => {
  it('ingests every message across several history pages, oldest first, then sets the cursor to the newest', async () => {
    db.cursor = tsFor(0)
    channel = makeMessages(450)

    await poll()

    expect(historyCalls.length).toBe(3)
    expect(historyCalls.map((u) => u.searchParams.get('cursor'))).toEqual([null, '200', '400'])
    for (const u of historyCalls) expect(u.searchParams.get('oldest')).toBe(tsFor(0))
    expect(ingestSent).toEqual(channel.map((m) => m.ts))
    expect(db.cursor).toBe(tsFor(450))
  })

  it('advances the cursor past messages the filter skips, so they are not refetched forever', async () => {
    db.cursor = tsFor(0)
    channel = [
      { ts: tsFor(1), text: 'a real question that is long enough', user: 'U1' },
      { ts: tsFor(2), text: 'posted by an integration bot here', bot_id: 'B1' },
    ]

    await poll()

    expect(ingestSent).toEqual([tsFor(1)])
    expect(db.cursor).toBe(tsFor(2))
  })
})

describe('pollChannel only advances the cursor through messages ingest accepted', () => {
  it('stops at the first transient failure and leaves the cursor on the last success', async () => {
    db.cursor = tsFor(0)
    channel = makeMessages(10)
    ingestStatus = (ts) => (ts === tsFor(4) ? 500 : 200)

    await poll()

    // 1-3 accepted, 4 failed, 5-10 never attempted this poll.
    expect(ingestSent).toEqual([tsFor(1), tsFor(2), tsFor(3), tsFor(4)])
    expect(db.cursor).toBe(tsFor(3))
  })

  it('re-sends from the failed message on the next poll once ingest recovers', async () => {
    db.cursor = tsFor(0)
    channel = makeMessages(10)
    ingestStatus = (ts) => (ts === tsFor(4) ? 503 : 200)
    await poll()

    ingestSent = []
    ingestStatus = () => 200
    await poll()

    expect(historyCalls[1].searchParams.get('oldest')).toBe(tsFor(3))
    expect(ingestSent).toEqual(channel.slice(3).map((m) => m.ts))
    expect(db.cursor).toBe(tsFor(10))
  })

  it('treats a network error, an ingest rate limit and an auth failure as transient', async () => {
    for (const failure of ['throw', 429, 401] as const) {
      db.cursor = tsFor(0)
      channel = makeMessages(3)
      ingestSent = []
      ingestStatus = (ts) => (ts === tsFor(2) ? failure : 200)

      await poll()

      expect(db.cursor, `failure=${failure}`).toBe(tsFor(1))
    }
  })

  it('does not touch the cursor when the very first message fails', async () => {
    db.cursor = tsFor(0)
    channel = makeMessages(3)
    ingestStatus = () => 500

    await poll()

    expect(db.writes).toEqual([])
    expect(db.cursor).toBe(tsFor(0))
  })

  it('skips a message ingest permanently rejects instead of blocking the channel behind it', async () => {
    db.cursor = tsFor(0)
    channel = makeMessages(5)
    ingestStatus = (ts) => (ts === tsFor(2) ? 400 : 200)

    await poll()

    expect(ingestSent).toEqual(channel.map((m) => m.ts))
    expect(db.cursor).toBe(tsFor(5))

    ingestSent = []
    await poll()
    expect(ingestSent).toEqual([])
  })

  it('also skips past payload-too-large and unprocessable rejections', async () => {
    db.cursor = tsFor(0)
    channel = makeMessages(3)
    ingestStatus = (ts) => (ts === tsFor(1) ? 413 : ts === tsFor(2) ? 422 : 200)

    await poll()

    expect(db.cursor).toBe(tsFor(3))
  })
})

describe('pollChannel with a backlog larger than the per-poll page cap', () => {
  it('ingests nothing out of order while the walk is incomplete, then drains every message exactly once in order', async () => {
    db.cursor = tsFor(0)
    const total = 200 * MAX_HISTORY_PAGES_PER_POLL * 2 + 137
    channel = makeMessages(total)

    // First poll reads only the newest pages; nothing older is reachable yet,
    // so nothing may be ingested and the cursor must stay put.
    await poll()
    expect(historyCalls.length).toBe(MAX_HISTORY_PAGES_PER_POLL)
    expect(ingestSent).toEqual([])
    expect(db.cursor).toBe(tsFor(0))

    let polls = 1
    while (db.cursor !== tsFor(total) && polls < 50) {
      await poll()
      polls++
    }

    expect(db.cursor).toBe(tsFor(total))
    expect(ingestSent).toEqual(channel.map((m) => m.ts))
    // Every request stays within the per-poll cap and never asks for a window
    // that starts above the stored cursor.
    for (const u of historyCalls) {
      const oldest = u.searchParams.get('oldest')!
      expect(compareSlackTs(oldest, tsFor(0))).toBeGreaterThanOrEqual(0)
    }
    // Resuming below the previous stopping point keeps this linear: the walk
    // down takes 3 polls and each of the 3 segments is ingested in 1 poll.
    expect(polls).toBe(5)
  })

  it('still picks up messages posted while a backlog walk is in progress', async () => {
    db.cursor = tsFor(0)
    const total = 200 * MAX_HISTORY_PAGES_PER_POLL + 50
    channel = makeMessages(total)

    await poll()
    channel.push(...makeMessages(3, total + 1))

    let polls = 1
    while (db.cursor !== tsFor(total + 3) && polls < 20) {
      await poll()
      polls++
    }

    expect(ingestSent).toEqual(channel.map((m) => m.ts))
  })

  it('does not lose messages when a transient ingest failure lands inside a resumed segment', async () => {
    db.cursor = tsFor(0)
    const total = 200 * MAX_HISTORY_PAGES_PER_POLL + 20
    channel = makeMessages(total)
    let failOnce = true
    ingestStatus = (ts) => {
      if (ts === tsFor(10) && failOnce) {
        failOnce = false
        return 500
      }
      return 200
    }

    let polls = 0
    while (db.cursor !== tsFor(total) && polls < 20) {
      await poll()
      polls++
    }

    // Every message arrives, in order; the one that failed is sent twice and
    // nothing else is repeated or missing.
    expect(ingestSent.filter((ts, i) => ingestSent.indexOf(ts) === i)).toEqual(channel.map((m) => m.ts))
    expect(ingestSent.filter((ts) => ts === tsFor(10))).toHaveLength(2)
    expect(ingestSent).toHaveLength(total + 1)
  })

  it('resumes the walk if Slack reports has_more without a next cursor', async () => {
    db.cursor = tsFor(0)
    channel = makeMessages(300)
    let stripped = false
    historyOverride = (url) => {
      if (stripped || url.searchParams.get('cursor') !== null) return undefined
      stripped = true
      const res = historyResponse(url)
      return {
        ...res,
        json: async () => ({ ...(await res.json()), response_metadata: {} }),
      } as unknown as Response
    }

    await poll()
    expect(ingestSent).toEqual([])

    await poll()
    await poll()
    expect(ingestSent).toEqual(channel.map((m) => m.ts))
  })
})

describe('pollChannel respects Slack rate limits', () => {
  it('backs off for Retry-After seconds after a 429 and leaves the cursor alone', async () => {
    db.cursor = tsFor(0)
    channel = makeMessages(3)
    let now = 1_000_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    historyOverride = () =>
      ({ ok: false, status: 429, headers: new Headers({ 'Retry-After': '30' }), json: async () => ({ ok: false, error: 'ratelimited' }) }) as unknown as Response

    await poll()
    expect(historyCalls.length).toBe(1)
    expect(db.writes).toEqual([])

    historyOverride = null
    now += 29_000
    await poll()
    expect(historyCalls.length).toBe(1)

    now += 2_000
    await poll()
    expect(historyCalls.length).toBe(2)
    expect(ingestSent).toEqual(channel.map((m) => m.ts))
  })
})

describe('compareSlackTs', () => {
  it('orders ts values that differ only past double precision', () => {
    expect(compareSlackTs('1700000000.000101', '1700000000.000100')).toBe(1)
    expect(compareSlackTs('1700000000.000100', '1700000000.000101')).toBe(-1)
    expect(compareSlackTs('1700000000.000100', '1700000000.000100')).toBe(0)
    expect(compareSlackTs('999999999.999999', '1700000000.000000')).toBe(-1)
    expect(compareSlackTs('1700000000.5', '1700000000.400000')).toBe(1)
  })
})

describe('pollChannel forwards Slack file attachments', () => {
  it('forwards file_share messages with empty or short text and sanitizes attachment metadata', async () => {
    db.cursor = tsFor(0)
    channel = [
      { ts: tsFor(1), user: 'U1', text: 'hi', files: [] },
      { ts: tsFor(2), user: 'U1', subtype: 'file_share', files: [{ name: 'shot.png', permalink: 'https://x.slack.com/files/1/shot.png' }] },
      { ts: tsFor(3), user: 'U1', subtype: 'file_share', text: 'help?', files: [{ name: 'trace.txt', permalink: 'https://x.slack.com/files/2/trace.txt' }] },
      { ts: tsFor(4), user: 'U1', text: 'see attached log file please', files: [{ name: '   ', permalink: '   ' }, null] },
    ]

    await poll()

    expect(ingestedPayloads).toEqual([
      { message_id: tsFor(2), content: '[Attachment: shot.png] — https://x.slack.com/files/1/shot.png' },
      { message_id: tsFor(3), content: 'help?\n\n[Attachment: trace.txt] — https://x.slack.com/files/2/trace.txt' },
      { message_id: tsFor(4), content: 'see attached log file please\n\n[Attachment: file]' },
    ])
  })

  it('shortens long message text so message plus attachment lines stay within MAX_INGEST_CONTENT_CHARS', async () => {
    db.cursor = tsFor(0)
    const bodyText = 'x'.repeat(7900)
    const longUrl = 'https://files.slack.com/files-pri/T1-F1/' + 'a'.repeat(120) + '/shot.png'
    channel = [
      { ts: tsFor(1), user: 'U1', text: bodyText, files: [{ name: 'shot.png', permalink: longUrl }] },
    ]

    await poll()

    expect(ingestedPayloads).toHaveLength(1)
    const forwarded = ingestedPayloads[0].content
    expect(forwarded.length).toBeLessThanOrEqual(8000)
    expect(forwarded).toContain(`[Attachment: shot.png] — ${longUrl}`)
    expect(forwarded.startsWith('x'.repeat(100))).toBe(true)
  })
})
