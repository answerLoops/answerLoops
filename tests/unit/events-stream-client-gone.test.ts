import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// app/api/events/stream/route.ts must free its stream slot and its LISTEN
// connection when the browser leaves, even when the platform never cancels the
// response body.
//
// Next only cancels the body when it gets to pipe it. If the browser has
// already gone by the time the route returns (a redirect or a quick navigation
// while auth() was still running), Next sees the response is closed and returns
// without touching the stream, so the body's cancel() never runs. Each such
// request used to hold one of the user's six stream slots and a Postgres
// connection until the 15-minute recycle. A handful of them locked the user
// out of live updates entirely, with every new stream refused as 429.

const { end, postgresFactory, auth } = vi.hoisted(() => {
  const endFn = vi.fn(async () => {})
  const factory = vi.fn((_url: string, options: Record<string, unknown>) => {
    const sql = () => {}
    Object.assign(sql, {
      options,
      unsafe: vi.fn(async () => []),
      end: endFn,
    })
    return sql
  })
  const authFn = vi.fn(async () => ({ user: { id: 42 }, orgId: 9 }))
  return { end: endFn, postgresFactory: factory, auth: authFn }
})

vi.mock('postgres', () => ({ default: postgresFactory }))
vi.mock('@/auth', () => ({ auth }))
vi.mock('@/lib/db/direct-url', () => ({
  getDirectDatabaseUrl: () => 'postgres://user@localhost:5432/db',
}))
vi.mock('@/lib/logger', () => ({
  logger: { debug: vi.fn(), warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}))

import { GET } from '@/app/api/events/stream/route'
import { MAX_STREAMS_PER_USER, streamCounts } from '@/lib/live-events-limits'

const URL = 'https://app.example.com/api/events/stream'
const counts = () => streamCounts('42', 9)

function requestWith(signal: AbortSignal) {
  return new Request(URL, { signal }) as never
}

describe('GET /api/events/stream when the browser has gone', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('opens no LISTEN and takes no slot when the browser left during auth', async () => {
    const controller = new AbortController()
    auth.mockImplementationOnce(async () => {
      controller.abort()
      return { user: { id: 42 }, orgId: 9 }
    })

    const res = await GET(requestWith(controller.signal))

    expect(res.headers.get('Content-Type')).not.toBe('text/event-stream')
    expect(postgresFactory).not.toHaveBeenCalled()
    expect(counts()).toEqual({ user: 0, org: 0 })
  })

  it('frees the slot and ends the connection when the request aborts and the body is never cancelled', async () => {
    const controller = new AbortController()
    const res = await GET(requestWith(controller.signal))
    expect(res.headers.get('Content-Type')).toBe('text/event-stream')
    expect(counts()).toEqual({ user: 1, org: 1 })

    // The disconnect Next reports through the request signal, with no cancel()
    // on the body, as when it skips piping a response that is already closed.
    controller.abort()

    expect(counts()).toEqual({ user: 0, org: 0 })
    expect(end).toHaveBeenCalledTimes(1)

    // Nothing is left running for the stream that was never read.
    await vi.advanceTimersByTimeAsync(20 * 60 * 1000)
    expect(end).toHaveBeenCalledTimes(1)
  })

  it('an abort followed by a cancel releases the slot only once', async () => {
    const controller = new AbortController()
    const res = await GET(requestWith(controller.signal))

    controller.abort()
    await res.body!.cancel()

    expect(counts()).toEqual({ user: 0, org: 0 })
    expect(end).toHaveBeenCalledTimes(1)

    // A slot released twice would let this user open more than the cap.
    const open: Response[] = []
    for (let i = 0; i < MAX_STREAMS_PER_USER; i++) open.push(await GET(new Request(URL) as never))
    expect(open.every((r) => r.status === 200)).toBe(true)
    expect((await GET(new Request(URL) as never)).status).toBe(429)
    for (const r of open) await r.body!.cancel()
    expect(counts()).toEqual({ user: 0, org: 0 })
  })

  it('many abandoned requests never lock the user out of live updates', async () => {
    for (let i = 0; i < MAX_STREAMS_PER_USER * 2; i++) {
      const controller = new AbortController()
      await GET(requestWith(controller.signal))
      controller.abort()
    }

    const res = await GET(new Request(URL) as never)
    expect(res.status).toBe(200)
    await res.body!.cancel()
    expect(counts()).toEqual({ user: 0, org: 0 })
  })
})
