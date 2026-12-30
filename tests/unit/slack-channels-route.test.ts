import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Settings and onboarding both read this route. It used to ask Slack for one
// page of 200, so a larger workspace saw a short list with nothing to say so.

vi.mock('@/lib/auth/org', () => ({ requireOrgAccess: async () => ({ ok: true, orgId: 1 }) }))
vi.mock('@/lib/db/queries/integrations', () => ({ getIntegration: async () => ({ bot_token: 'xoxb-test' }) }))

import { GET } from '@/app/api/slack/channels/route'

const reply = (body: unknown, init?: ResponseInit) => new Response(JSON.stringify(body), init)
const channel = (n: number) => ({ id: `C${n}`, name: `room-${String(n).padStart(4, '0')}`, is_member: false, num_members: 1, topic: 'x' })
const get = () => GET(new Request('http://localhost/api/slack/channels') as never)
const cursors: string[] = []

function serve(pages: Record<string, () => Response>) {
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    const cursor = (init.body as URLSearchParams).get('cursor') ?? ''
    cursors.push(cursor)
    return pages[cursor]()
  }))
}

describe('GET /api/slack/channels', () => {
  beforeEach(() => { cursors.length = 0; vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

  it('follows next_cursor to the last page and sorts the whole list', async () => {
    const range = (a: number, b: number) => Array.from({ length: b - a }, (_, i) => channel(a + i))
    serve({
      '': () => reply({ ok: true, channels: range(200, 400), response_metadata: { next_cursor: 'p2' } }),
      p2: () => reply({ ok: true, channels: [], response_metadata: { next_cursor: 'p3' } }),
      p3: () => reply({ ok: true, channels: range(0, 200), response_metadata: { next_cursor: '' } }),
    })
    const list = await (await get()).json()
    expect(cursors).toEqual(['', 'p2', 'p3'])
    expect(list).toHaveLength(400)
    expect(list[0]).toEqual({ id: 'C0', name: 'room-0000', is_member: false, num_members: 1 })
    expect(list.at(-1).name).toBe('room-0399')
  })

  it('waits out a rate limit in the middle of the list', async () => {
    let asked = 0
    serve({
      '': () => reply({ ok: true, channels: [channel(1)], response_metadata: { next_cursor: 'p2' } }),
      p2: () => (asked++ === 0
        ? reply({ ok: false, error: 'ratelimited' }, { status: 429, headers: { 'Retry-After': '3' } })
        : reply({ ok: true, channels: [channel(2)] })),
    })
    const pending = get()
    await vi.advanceTimersByTimeAsync(3_000)
    expect(await (await pending).json()).toHaveLength(2)
  })

  it('returns an error, not a short list, when a later page fails', async () => {
    serve({
      '': () => reply({ ok: true, channels: [channel(1)], response_metadata: { next_cursor: 'p2' } }),
      p2: () => reply({ ok: false, error: 'invalid_cursor' }),
    })
    const res = await get()
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'invalid_cursor' })
  })
})
