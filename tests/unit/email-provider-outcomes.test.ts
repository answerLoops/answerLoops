import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// What the Gmail and Outlook clients report when a token refresh or a send
// fails, which decides whether a reply is retried from another address and
// whether the mailbox is marked disconnected. Also covers storing the new
// refresh token a provider hands back on refresh.

const h = vi.hoisted(() => ({
  refreshAccessToken: vi.fn(),
  updateOauthAccessToken: vi.fn(),
}))

vi.mock('google-auth-library', () => ({
  OAuth2Client: class {
    refreshAccessToken(...args: unknown[]) {
      return h.refreshAccessToken(...args)
    }
    setCredentials() {}
  },
}))
vi.mock('@/lib/db/queries/email-oauth', () => ({ updateOauthAccessToken: h.updateOauthAccessToken }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))

const ENV_KEYS = ['GMAIL_CLIENT_ID', 'GMAIL_CLIENT_SECRET', 'OUTLOOK_CLIENT_ID', 'OUTLOOK_CLIENT_SECRET', 'MOCK_EXTERNALS']
const ORIGINAL_ENV = { ...process.env }

beforeEach(() => {
  vi.clearAllMocks()
  vi.unstubAllGlobals()
  for (const key of ENV_KEYS) delete process.env[key]
  process.env.GMAIL_CLIENT_ID = 'client-id'
  process.env.GMAIL_CLIENT_SECRET = 'client-secret'
  process.env.OUTLOOK_CLIENT_ID = 'client-id'
  process.env.OUTLOOK_CLIENT_SECRET = 'client-secret'
})

afterEach(() => {
  vi.unstubAllGlobals()
  process.env = { ...ORIGINAL_ENV }
})

function response(status: number, body: unknown = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  }
}

/** A fetch that failed before reaching the server, as undici reports it. */
function neverConnected(code: string) {
  return Object.assign(new TypeError('fetch failed'), { cause: { code } })
}

const expired = (provider: 'gmail' | 'outlook') => ({
  id: 1,
  org_id: 5,
  provider,
  mailbox_address: 'org@acme.test',
  granted_scope: 'send',
  status: 'connected' as const,
  disconnected_at: null,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
  access_token: 'stale-token',
  access_token_expires_at: new Date(Date.now() - 60_000).toISOString(),
  refresh_token: 'stored-rt',
})

describe('send-outcome helpers', () => {
  it('treats a send that never connected as not sent, and any other throw as unknown', async () => {
    const { outcomeOfThrownSend } = await import('@/lib/email/send-outcome')
    for (const code of ['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH']) {
      expect(outcomeOfThrownSend(neverConnected(code)), code).toBe('not_sent')
    }
    for (const err of [
      neverConnected('ECONNRESET'),
      neverConnected('UND_ERR_SOCKET'),
      Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' }),
      new Error('boom'),
      null,
      'string error',
    ]) {
      expect(outcomeOfThrownSend(err)).toBe('unknown')
    }
  })

  it('treats a 4xx as a refusal and a 5xx as unknown', async () => {
    const { outcomeOfErrorStatus } = await import('@/lib/email/send-outcome')
    for (const status of [400, 401, 403, 404, 429]) expect(outcomeOfErrorStatus(status), String(status)).toBe('not_sent')
    for (const status of [500, 502, 503, 504]) expect(outcomeOfErrorStatus(status), String(status)).toBe('unknown')
  })

  it('recognises only the OAuth codes that mean the grant is gone', async () => {
    const { isReauthError } = await import('@/lib/email/send-outcome')
    for (const code of ['invalid_grant', 'interaction_required', 'consent_required', 'login_required']) {
      expect(isReauthError(code), code).toBe(true)
    }
    for (const code of ['temporarily_unavailable', 'server_error', 'invalid_client', '', undefined, null, 42]) {
      expect(isReauthError(code), String(code)).toBe(false)
    }
  })
})

describe('getValidGmailAccessToken', () => {
  it('stores a new refresh token Google hands back', async () => {
    h.refreshAccessToken.mockResolvedValue({
      credentials: { access_token: 'new-at', refresh_token: 'rotated-rt', expiry_date: Date.now() + 3600_000 },
    })
    const { getValidGmailAccessToken } = await import('@/lib/email/gmail')
    expect(await getValidGmailAccessToken(expired('gmail'))).toBe('new-at')
    expect(h.updateOauthAccessToken).toHaveBeenCalledWith(5, 'new-at', expect.any(String), 'rotated-rt')
  })

  it('keeps the stored refresh token when Google sends back the same one', async () => {
    h.refreshAccessToken.mockResolvedValue({
      credentials: { access_token: 'new-at', refresh_token: 'stored-rt', expiry_date: Date.now() + 3600_000 },
    })
    const { getValidGmailAccessToken } = await import('@/lib/email/gmail')
    await getValidGmailAccessToken(expired('gmail'))
    expect(h.updateOauthAccessToken).toHaveBeenCalledWith(5, 'new-at', expect.any(String), null)
  })

  it('reads the grant error from the response body as well as the message', async () => {
    h.refreshAccessToken.mockRejectedValue(
      Object.assign(new Error('Request failed with status code 400'), { response: { data: { error: 'invalid_grant' } } })
    )
    const { getValidGmailAccessToken } = await import('@/lib/email/gmail')
    expect(await getValidGmailAccessToken(expired('gmail'))).toEqual({ error: 'reauth_required' })
  })

  it('reports a network error or outage as temporary, not as a dead grant', async () => {
    const { getValidGmailAccessToken } = await import('@/lib/email/gmail')
    for (const err of [
      neverConnected('ENOTFOUND'),
      Object.assign(new Error('Request failed with status code 503'), { response: { data: { error: 'server_error' } } }),
    ]) {
      h.refreshAccessToken.mockRejectedValueOnce(err)
      expect(await getValidGmailAccessToken(expired('gmail'))).toEqual({ error: 'temporarily_unavailable' })
    }
    expect(h.updateOauthAccessToken).not.toHaveBeenCalled()
  })

  it('reports missing app credentials as temporary, so the mailbox stays connected', async () => {
    delete process.env.GMAIL_CLIENT_ID
    const { getValidGmailAccessToken } = await import('@/lib/email/gmail')
    expect(await getValidGmailAccessToken(expired('gmail'))).toEqual({ error: 'temporarily_unavailable' })
    expect(h.refreshAccessToken).not.toHaveBeenCalled()
  })
})

describe('getValidOutlookAccessToken', () => {
  it('stores the new refresh token Microsoft hands back on every refresh', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response(200, { access_token: 'new-at', refresh_token: 'rotated-rt', expires_in: 3600 })))
    const { getValidOutlookAccessToken } = await import('@/lib/email/outlook')
    expect(await getValidOutlookAccessToken(expired('outlook'))).toBe('new-at')
    expect(h.updateOauthAccessToken).toHaveBeenCalledWith(5, 'new-at', expect.any(String), 'rotated-rt')
  })

  it('reports interaction_required as a dead grant', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response(400, { error: 'interaction_required' })))
    const { getValidOutlookAccessToken } = await import('@/lib/email/outlook')
    expect(await getValidOutlookAccessToken(expired('outlook'))).toEqual({ error: 'reauth_required' })
  })

  it('reports an outage, an unreadable body or a network error as temporary', async () => {
    const unreadable = { ok: false, status: 502, json: async () => { throw new SyntaxError('Unexpected token <') }, text: async () => '<html>' }
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response(503, { error: 'temporarily_unavailable' }))
      .mockResolvedValueOnce(unreadable)
      .mockRejectedValueOnce(neverConnected('ECONNREFUSED'))
    vi.stubGlobal('fetch', fetchMock)
    const { getValidOutlookAccessToken } = await import('@/lib/email/outlook')
    for (let i = 0; i < 3; i++) {
      expect(await getValidOutlookAccessToken(expired('outlook'))).toEqual({ error: 'temporarily_unavailable' })
    }
    expect(h.updateOauthAccessToken).not.toHaveBeenCalled()
  })
})

describe('sendGmail outcomes', () => {
  const params = { to: 'a@b.test', from: 'org@acme.test', subject: 's', text: 't', headers: {} }

  it('reports a server error on the send as unknown', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response(503)))
    const { sendGmail } = await import('@/lib/email/gmail')
    expect(await sendGmail('at', params)).toEqual({ error: expect.stringContaining('503'), outcome: 'unknown' })
  })

  it('reports a dropped connection as unknown and a failed lookup as not sent', async () => {
    const { sendGmail } = await import('@/lib/email/gmail')
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(neverConnected('ECONNRESET')))
    expect(await sendGmail('at', params)).toMatchObject({ outcome: 'unknown' })
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(neverConnected('ENOTFOUND')))
    expect(await sendGmail('at', params)).toMatchObject({ outcome: 'not_sent' })
  })
})

describe('sendOutlook outcomes', () => {
  const params = { to: 'a@b.test', from: 'org@acme.test', subject: 's', text: 't' }
  const threaded = { ...params, inReplyTo: '<prior@b.test>', references: '<prior@b.test>' }
  const sentProps = (fetchMock: ReturnType<typeof vi.fn>, call: number) =>
    JSON.parse(fetchMock.mock.calls[call][1].body as string).message.singleValueExtendedProperties

  it('sends again without the threading properties when Outlook refuses them', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(response(400, { error: { code: 'ErrorInvalidProperty' } })).mockResolvedValueOnce(response(202))
    vi.stubGlobal('fetch', fetchMock)
    const { sendOutlook } = await import('@/lib/email/outlook')
    expect(await sendOutlook('at', threaded)).toEqual({ success: true })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(sentProps(fetchMock, 0)).toHaveLength(2)
    expect(sentProps(fetchMock, 1)).toBeUndefined()
  })

  it('reports not sent when the plain retry is refused too, and never retries a reply without threading', async () => {
    const { sendOutlook } = await import('@/lib/email/outlook')
    const twice = vi.fn().mockResolvedValue(response(400))
    vi.stubGlobal('fetch', twice)
    expect(await sendOutlook('at', threaded)).toMatchObject({ outcome: 'not_sent' })
    expect(twice).toHaveBeenCalledTimes(2)

    const once = vi.fn().mockResolvedValue(response(400))
    vi.stubGlobal('fetch', once)
    expect(await sendOutlook('at', params)).toMatchObject({ outcome: 'not_sent' })
    expect(once).toHaveBeenCalledTimes(1)
  })

  it('does not retry on any refusal other than a 400', async () => {
    const fetchMock = vi.fn().mockResolvedValue(response(403))
    vi.stubGlobal('fetch', fetchMock)
    const { sendOutlook } = await import('@/lib/email/outlook')
    expect(await sendOutlook('at', threaded)).toMatchObject({ outcome: 'not_sent' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('reports a server error or dropped connection as unknown, without retrying', async () => {
    const { sendOutlook } = await import('@/lib/email/outlook')
    for (const outcome of [() => Promise.resolve(response(500)), () => Promise.reject(neverConnected('ECONNRESET'))]) {
      const fetchMock = vi.fn().mockImplementationOnce(outcome)
      vi.stubGlobal('fetch', fetchMock)
      expect(await sendOutlook('at', threaded)).toMatchObject({ outcome: 'unknown' })
      expect(fetchMock).toHaveBeenCalledTimes(1)
    }
  })

  it('reports a failed lookup as not sent', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(neverConnected('ENOTFOUND')))
    const { sendOutlook } = await import('@/lib/email/outlook')
    expect(await sendOutlook('at', params)).toMatchObject({ outcome: 'not_sent' })
  })
})
