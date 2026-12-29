import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

import { joinSlackChannels, joinWarning } from '@/lib/slack/join-channels'

// Fix for the real bug found while debugging live Slack ingestion: Slack
// never auto-adds a bot to a channel just because a scope was granted — a
// bot has to explicitly call conversations.join (which itself requires the
// channels:join scope). Before this fix, picking a channel in the UI saved
// cleanly but left the bot outside it every time; the poller's
// conversations.history calls then failed with not_in_channel forever, with
// nothing surfacing that anywhere outside a server log. That's exactly the
// "looks configured, silently does nothing" failure mode this project
// doesn't want (see the escalation-user-group Known Issue raised the same
// session, over the same principle).
//
// joinSlackChannels has no dependency on next-auth/DB, so it's tested
// directly against a mocked global.fetch — no need to mock '@/auth' just to
// reach it (this repo has no existing precedent for mocking '@/auth' in a
// unit test, and next-auth doesn't resolve cleanly outside a real Next.js
// runtime, same issue hit earlier this session with a component test that
// transitively pulled in the real module).

const ROOT = process.cwd()

function read(relPath: string): string {
  const abs = path.join(ROOT, relPath)
  expect(fs.existsSync(abs), `File not found: ${relPath}`).toBe(true)
  return fs.readFileSync(abs, 'utf-8')
}

describe('joinSlackChannels', () => {
  const originalFetch = global.fetch

  beforeEach(() => {
    global.fetch = vi.fn()
  })

  afterEach(() => {
    global.fetch = originalFetch
  })

  it('calls conversations.join for every channel with the bot token', async () => {
    vi.mocked(global.fetch).mockResolvedValue({
      json: async () => ({ ok: true }),
    } as Response)

    await joinSlackChannels('xoxb-test-token', ['C1', 'C2'])

    expect(global.fetch).toHaveBeenCalledTimes(2)
    const [url, init] = vi.mocked(global.fetch).mock.calls[0]
    expect(url).toBe('https://slack.com/api/conversations.join')
    expect((init as RequestInit).method).toBe('POST')
    expect((init!.headers as Record<string, string>).Authorization).toBe('Bearer xoxb-test-token')
  })

  it('reports every failed channel — nothing is silently dropped', async () => {
    vi.mocked(global.fetch).mockImplementation(async (_url, init) => {
      const body = new URLSearchParams((init as RequestInit).body as string)
      const channel = body.get('channel')
      if (channel === 'C-private') {
        return { json: async () => ({ ok: false, error: 'channel_not_found' }) } as Response
      }
      return { json: async () => ({ ok: true }) } as Response
    })

    const { failed } = await joinSlackChannels('xoxb-test-token', ['C-public', 'C-private'])

    expect(failed).toEqual([{ channelId: 'C-private', error: 'channel_not_found' }])
  })

  it('reports a network failure as a failed channel rather than throwing', async () => {
    vi.mocked(global.fetch).mockRejectedValue(new Error('fetch failed'))

    const { failed } = await joinSlackChannels('xoxb-test-token', ['C1'])

    expect(failed).toEqual([{ channelId: 'C1', error: 'network_error' }])
  })

  it('returns no failures when every channel joins successfully', async () => {
    vi.mocked(global.fetch).mockResolvedValue({ json: async () => ({ ok: true }) } as Response)

    const { failed } = await joinSlackChannels('xoxb-test-token', ['C1', 'C2', 'C3'])

    expect(failed).toEqual([])
  })
})

// Against a real workspace, Slack let about 280 joins through at once and then
// answered 429 with `Retry-After: 10`, letting roughly one a second through.
describe('joinSlackChannels: large selections and Slack rate limits', () => {
  const ids = (n: number) => Array.from({ length: n }, (_, i) => `C${i + 1}`)
  const reply = (body: unknown) => new Response(JSON.stringify(body))
  const limited = () =>
    new Response(JSON.stringify({ ok: false, error: 'ratelimited' }), { status: 429, headers: { 'Retry-After': '10' } })
  const channelOf = (init?: RequestInit) => new URLSearchParams(String(init?.body)).get('channel') ?? ''

  // Slack with an allowance of joins that never refills unless a test says so.
  function fakeSlack(opts: { allowance?: () => number; members?: string[]; listOk?: boolean } = {}) {
    const joined = new Set(opts.members)
    const joinCalls: string[] = []
    let inFlight = 0
    let mostInFlight = 0
    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).endsWith('/conversations.list')) {
        if (opts.listOk === false) return reply({ ok: false, error: 'missing_scope' })
        return reply({ ok: true, channels: ids(500).map((id) => ({ id, name: id, is_member: joined.has(id), num_members: 1 })) })
      }
      const channel = channelOf(init)
      joinCalls.push(channel)
      mostInFlight = Math.max(mostInFlight, ++inFlight)
      await Promise.resolve()
      inFlight--
      if (opts.allowance && joined.size - (opts.members?.length ?? 0) >= opts.allowance()) return limited()
      joined.add(channel)
      return reply({ ok: true })
    })
    vi.stubGlobal('fetch', fetchMock)
    return { joined, joinCalls, mostInFlight: () => mostInFlight }
  }

  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

  it('runs only a few joins at a time', async () => {
    const slack = fakeSlack()
    await joinSlackChannels('xoxb', ids(60))
    expect(slack.joined.size).toBe(60)
    expect(slack.mostInFlight()).toBeLessThanOrEqual(5)
  })

  it('waits for Retry-After and then joins the channel Slack turned away', async () => {
    const start = Date.now()
    const slack = fakeSlack({ allowance: () => (Date.now() - start >= 10_000 ? 100 : 3) })
    const done = joinSlackChannels('xoxb', ids(8))
    await vi.advanceTimersByTimeAsync(9_000)
    expect(slack.joined.size).toBe(3)
    await vi.advanceTimersByTimeAsync(2_000)
    expect((await done).failed).toEqual([])
    expect(slack.joined.size).toBe(8)
  })

  it('gives up before the save outlasts the request, and reports every channel that is left', async () => {
    const slack = fakeSlack({ allowance: () => 20 })
    const start = Date.now()
    const done = joinSlackChannels('xoxb', ids(300))
    await vi.advanceTimersByTimeAsync(60_000)
    const { failed } = await done
    expect(failed).toHaveLength(280)
    expect(failed.every((f) => f.error === 'ratelimited')).toBe(true)
    expect(Date.now() - start).toBeLessThanOrEqual(60_000)
    // It stops asking once the limit outlasts the budget.
    expect(slack.joinCalls.length).toBeLessThan(60)
  })

  it('saving again spends the allowance only on channels the bot is not in yet', async () => {
    const slack = fakeSlack({ members: ids(280) })
    const { failed } = await joinSlackChannels('xoxb', ids(300))
    expect(failed).toEqual([])
    expect(slack.joinCalls.toSorted()).toEqual(ids(300).slice(280).toSorted())
  })

  it('still joins everything when the channel list cannot be read', async () => {
    const slack = fakeSlack({ listOk: false })
    expect((await joinSlackChannels('xoxb', ids(30))).failed).toEqual([])
    expect(slack.joined.size).toBe(30)
  })
})

describe('joinWarning: asks for a manual invite only where one is needed', () => {
  it('says nothing when the bot is in every channel', () => {
    expect(joinWarning(3, [])).toBeUndefined()
  })

  it('names the private channel and leaves the others out of the invite list', () => {
    const text = joinWarning(300, [
      { channelId: 'C-private', error: 'channel_not_found' },
      { channelId: 'C-late1', error: 'ratelimited' },
      { channelId: 'C-late2', error: 'ratelimited' },
      { channelId: 'C-old', error: 'is_archived' },
    ])!
    expect(text).toContain('296 of 300')
    expect(text).toMatch(/manual invite in Slack \([^)]*\): C-private\./)
    expect(text).toMatch(/2 still have to wait\. Save again/)
    expect(text).toContain('C-old (is_archived)')
    expect(text).not.toContain('C-late')
  })

  it('does not mention private channels when only the rate limit got in the way', () => {
    expect(joinWarning(300, [{ channelId: 'C1', error: 'ratelimited' }])).not.toMatch(/private/i)
  })
})

describe('OAuth scope request includes channels:join', () => {
  it('app/api/slack/install/route.ts requests channels:join, not just the app dashboard config', () => {
    const src = read('app/api/slack/install/route.ts')
    // The dashboard's configured Bot Token Scopes are not what gets granted —
    // the `scope` query param on the OAuth authorize URL is. Adding the scope
    // in Slack's app config alone would silently do nothing without this.
    expect(src).toMatch(/const SCOPES = '[^']*channels:join[^']*'/)
  })
})

describe('saveSlackChannelsAction and saveSlackIntegrationAction surface join failures as a warning, never swallow them', () => {
  const src = read('lib/actions/integrations.ts')

  it('saveSlackChannelsAction calls joinSlackChannels and returns a warning on partial failure', () => {
    const idx = src.indexOf('export async function saveSlackChannelsAction')
    const body = src.slice(idx, src.indexOf('\n}', src.indexOf('return warning', idx)))
    expect(body).toContain('joinSlackChannels(existing.bot_token, channelIds)')
    expect(body).toContain('return warning ? { warning } : null')
  })

  it('saveSlackIntegrationAction (manual/polling connect) gets the same auto-join treatment', () => {
    const idx = src.indexOf('export async function saveSlackIntegrationAction')
    const body = src.slice(idx, src.indexOf('\n}', src.indexOf('return warning', idx)))
    expect(body).toContain('joinSlackChannels(botToken, channelIdList)')
    expect(body).toContain('return warning ? { warning } : null')
  })
})

describe('Slack settings: Events API endpoint only shown to self-hosted deployments', () => {
  const src = read('components/settings/slack.tsx')

  it('gates the endpoint block on deployment mode instead of showing it to every org', () => {
    expect(src).toContain('getCurrentDeploymentMode()')
    expect(src).toContain("setSelfHosted(mode === 'self-hosted')")
    const idx = src.indexOf('Events API endpoint (for webhook mode)')
    // The block must be inside a `{selfHosted && (...)}` guard, not rendered unconditionally.
    expect(src.slice(idx - 200, idx)).toContain('{selfHosted && (')
  })
})
