import { generateKeyPairSync } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { logger } from '@/lib/logger'

// What each sender reports when the platform refuses a reply, and when nobody
// can tell whether it was posted. Only fetch and the database are replaced, so
// the real clients (Octokit and Resend included) turn failures into errors.
// Discourse and Circle have most of their cases in their own files.

const { getIntegration, getRepoByOwnerAndName, fetchMock } = vi.hoisted(() => ({
  getIntegration: vi.fn(),
  getRepoByOwnerAndName: vi.fn(),
  fetchMock: vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(),
}))
vi.mock('@/lib/mock-mode', () => ({ MOCK_EXTERNALS: false }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('@/lib/db/queries/integrations', () => ({ getIntegration }))
vi.mock('@/lib/db/queries/github', () => ({ getRepoByOwnerAndName, getRepos: vi.fn() }))
vi.mock('@/lib/db/queries/email-messages', () => ({
  getLatestInboundForTicket: vi.fn(async () => null),
  recordOutboundEmail: vi.fn(async () => { throw new Error('database unavailable') }),
}))
vi.mock('@/lib/google-chat/auth', () => ({ getGoogleChatAccessToken: vi.fn(async () => 'token') }))

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const timedOut = async () => { throw new DOMException('The operation timed out', 'TimeoutError') }

const SENT = (messageId: string) => ({ outcome: 'sent', messageId })
const REJECTED = { outcome: 'rejected' }
const UNKNOWN = { outcome: 'unknown' }

beforeEach(() => {
  vi.clearAllMocks()
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
  getIntegration.mockResolvedValue({ enabled: 1, bot_token: 'token' })
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

const slack = async (text = 'hi') => (await import('@/lib/slack/send')).sendToSlackChannel('C1', text, 3)
const discord = async (text = 'hi') => (await import('@/lib/discord/send')).sendToChannel('1', text, 3)
const telegram = async (text = 'hi') => (await import('@/lib/telegram/send')).sendToTelegramChat('1', text, 3)
const googleChat = async (text = 'hi') => (await import('@/lib/google-chat/send')).sendToGoogleChatSpace('spaces/1', text)

describe.each([
  { name: 'Slack', module: 'slack/send', send: slack, ok: { ok: true, ts: '17.1' }, id: '17.1', refusal: () => json({ ok: false, error: 'channel_not_found' }) },
  { name: 'Discord', module: 'discord/send', send: discord, ok: { id: '99' }, id: '99', refusal: () => json({ message: 'Missing Access' }, 403) },
  { name: 'Telegram', module: 'telegram/send', send: telegram, ok: { ok: true, result: { message_id: 7 } }, id: '7', refusal: () => json({ ok: false }, 400) },
  { name: 'Google Chat', module: 'google-chat/send', send: googleChat, ok: { name: 'spaces/1/messages/2' }, id: 'spaces/1/messages/2', refusal: () => json({ error: {} }, 404) },
])('$name', ({ module, send, ok, id, refusal }) => {
  it('reports the posted message', async () => {
    fetchMock.mockResolvedValue(json(ok))
    expect(await send()).toEqual(SENT(id))
  })

  it('reports a refusal', async () => {
    fetchMock.mockResolvedValue(refusal())
    expect(await send()).toEqual(REJECTED)
  })

  it.each([
    ['the request times out', timedOut],
    ['the platform has a server error', async () => new Response('<html>bad gateway</html>', { status: 502 })],
    ['the answer has no message id', async () => json({ ok: true })],
    ['the answer cannot be read', async () => new Response('', { status: 200 })],
  ])('cannot tell when %s', async (_name, answer) => {
    fetchMock.mockImplementation(answer)
    expect(await send()).toEqual(UNKNOWN)
  })

  it.each([
    ['times out', timedOut, 'TimeoutError'],
    ['is dropped', async () => { throw new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } }) }, 'TypeError'],
  ])('logs the error when the request %s', async (_name, answer, errorName) => {
    fetchMock.mockImplementation(answer)
    await send()
    expect(logger.error).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ module, error: expect.objectContaining({ name: errorName }) })
    )
  })

  it('cannot tell when a later part of a long reply is refused: the first part is already up', async () => {
    fetchMock.mockResolvedValueOnce(json(ok)).mockResolvedValueOnce(refusal())
    expect(await send('a long reply.\n'.repeat(500))).toEqual(UNKNOWN)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })
})

describe('Slack', () => {
  it('cannot tell when Slack says it failed while handling the call', async () => {
    fetchMock.mockResolvedValue(json({ ok: false, error: 'internal_error' }))
    expect(await slack()).toEqual(UNKNOWN)
  })
})

describe('sendInParts', () => {
  it('starts no new part once the reply has taken too long', async () => {
    vi.useFakeTimers()
    try {
      const { sendInParts, sentAs } = await import('@/lib/channels/send-result')
      const sendPart = vi.fn(async () => { vi.advanceTimersByTime(31_000); return sentAs('id') })
      expect(await sendInParts(['a', 'b', 'c', 'd'], sendPart, { module: 'test' })).toEqual(UNKNOWN)
      expect(sendPart).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('Discourse', () => {
  it('posted nothing when the site refuses the connection', async () => {
    // The real request, to a port nothing listens on.
    vi.stubEnv('DEPLOYMENT_MODE', 'self-hosted')
    getIntegration.mockResolvedValue({ enabled: 1, bot_token: 'key', team_id: 'http://127.0.0.1:1', bot_username: 'support' })
    const { postToDiscourseTopic } = await import('@/lib/discourse/send')
    expect(await postToDiscourseTopic('42', 'hi', 3)).toEqual(REJECTED)
  })
})

describe('email through Resend', () => {
  const send = async () => (await import('@/lib/email/reply')).sendEmailReply('customer@example.com', 'hi', 3, 1)
  beforeEach(() => {
    vi.stubEnv('RESEND_API_KEY', '<your-api-key>')
    getIntegration.mockResolvedValue({ enabled: 1 })
  })

  it('reports a sent email even when keeping a record of it fails', async () => {
    fetchMock.mockResolvedValue(json({ id: 'email-1' }))
    expect(await send()).toEqual({ outcome: 'sent', messageId: expect.stringMatching(/^<.+>$/) })
  })

  it('reports a refusal', async () => {
    fetchMock.mockResolvedValue(json({ statusCode: 422, name: 'validation_error', message: 'no' }, 422))
    expect(await send()).toEqual(REJECTED)
  })

  it('gives the request a timeout, and cannot tell when it runs out', async () => {
    fetchMock.mockImplementation(async (_url, init) => {
      expect(init?.signal).toBeInstanceOf(AbortSignal)
      return timedOut()
    })
    expect(await send()).toEqual(UNKNOWN)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})

describe('GitHub', () => {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs1', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } })
  const issue = { source_message_id: 'github-issue-acme-app-5', source_thread_id: null, source_channel_id: 'acme/app' }
  const discussion = { ...issue, source_message_id: 'github-discussion-acme-app-6' }
  const post = async (ticket: typeof issue) =>
    (await import('@/lib/channels/post-reply')).postReplyToGithub(ticket as never, 'hi', 3)

  // Answers GitHub's token request, and hands everything else to `answer`.
  function github(answer: (url: string, init?: RequestInit) => Promise<Response>) {
    fetchMock.mockImplementation(async (url, init) =>
      url.endsWith('/access_tokens')
        ? json({ token: 'ghs_x', expires_at: new Date(Date.now() + 3_600_000).toISOString(), permissions: {}, repository_selection: 'all' }, 201)
        : answer(url, init)
    )
  }
  const isMutation = (init?: RequestInit) => String(init?.body).includes('addDiscussionComment')
  const found = { data: { repository: { discussion: { id: 'D_1' } } } }

  beforeEach(() => {
    vi.stubEnv('GITHUB_APP_ID', '1')
    vi.stubEnv('GITHUB_APP_PRIVATE_KEY', Buffer.from(privateKey).toString('base64'))
    getRepoByOwnerAndName.mockResolvedValue({ org_id: 3, installation_id: 42 })
  })

  it('reports the posted comment', async () => {
    github(async () => json({ id: 999 }, 201))
    expect(await post(issue)).toEqual(SENT('999'))
  })

  it('reports a refusal', async () => {
    github(async () => json({ message: 'Not Found' }, 404))
    expect(await post(issue)).toEqual(REJECTED)
  })

  it('cannot tell when GitHub has a server error', async () => {
    github(async () => json({ message: 'oops' }, 502))
    expect(await post(issue)).toEqual(UNKNOWN)
  })

  it('gives up on a comment GitHub never answers, and cannot tell', async () => {
    const realTimeout = AbortSignal.timeout.bind(AbortSignal)
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => realTimeout(20))
    github((_url, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal!.reason))
    }))
    expect(await post(issue)).toEqual(UNKNOWN)
    expect(timeout).toHaveBeenCalledWith(30_000)
  })

  it.each([
    ['times out', 43, timedOut],
    ['gets a server error', 44, async () => json({ message: 'oops' }, 502)],
  ])('posted nothing when the token request %s', async (_name, installation_id, answer) => {
    // An installation no other test uses: Octokit keeps the tokens it got.
    getRepoByOwnerAndName.mockResolvedValue({ org_id: 3, installation_id })
    fetchMock.mockImplementation(answer)
    expect(await post(issue)).toEqual(REJECTED)
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([expect.stringMatching(/access_tokens$/)])
  })

  it('posted nothing when the discussion cannot be looked up', async () => {
    github(timedOut)
    expect(await post(discussion)).toEqual(REJECTED)
  })

  it('reports a discussion comment GitHub refuses with 200 and an errors list', async () => {
    github(async (_url, init) => json(isMutation(init) ? { data: null, errors: [{ message: 'Resource not accessible by integration' }] } : found))
    expect(await post(discussion)).toEqual(REJECTED)
  })

  it('cannot tell when the discussion comment times out', async () => {
    github(async (_url, init) => (isMutation(init) ? timedOut() : json(found)))
    expect(await post(discussion)).toEqual(UNKNOWN)
  })
})
