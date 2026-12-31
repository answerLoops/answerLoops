import { generateKeyPairSync } from 'node:crypto'
import { createServer, type AddressInfo, type Server, type Socket } from 'node:net'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

// A Google token request that never gets an answer must give up well before a
// draft being sent counts as unconfirmed. The real Google library runs here,
// against a proxy that accepts the connection and then stays silent.

vi.mock('@/lib/mock-mode', () => ({ MOCK_EXTERNALS: false }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('@/lib/db/queries/email-oauth', () => ({ updateOauthAccessToken: vi.fn() }))

let silent: Server
const sockets: Socket[] = []
const realTimeout = AbortSignal.timeout.bind(AbortSignal)
const timeout = vi.spyOn(AbortSignal, 'timeout')

beforeAll(async () => {
  silent = createServer((socket) => { sockets.push(socket); socket.on('error', () => {}) })
  await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve))
})
afterAll(() => {
  sockets.forEach((socket) => socket.destroy())
  silent.close()
  vi.restoreAllMocks()
})
beforeEach(() => {
  sockets.length = 0
  timeout.mockClear()
  vi.stubEnv('HTTPS_PROXY', `http://127.0.0.1:${(silent.address() as AddressInfo).port}`)
  vi.stubEnv('NO_PROXY', '')
})
afterEach(() => { vi.unstubAllEnvs() })

describe('a Google token request that stalls', () => {
  it('gives up after 10 seconds, asked once, for Gmail', async () => {
    timeout.mockImplementation(() => realTimeout(50))
    vi.stubEnv('GMAIL_CLIENT_ID', 'client-id')
    vi.stubEnv('GMAIL_CLIENT_SECRET', '<your-client-secret>')
    const { getValidGmailAccessToken } = await import('@/lib/email/gmail')

    const result = await getValidGmailAccessToken({ org_id: 3, access_token: null, refresh_token: '<refresh-token>' } as never)

    expect(result).toEqual({ error: 'temporarily_unavailable' })
    expect(timeout.mock.calls).toEqual([[10_000]])
    expect(sockets).toHaveLength(1)
  })

  it('gives up after 10 seconds, asked once, for Google Chat', async () => {
    timeout.mockImplementation(() => realTimeout(50))
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } })
    vi.stubEnv('GOOGLE_CHAT_SERVICE_ACCOUNT_JSON', JSON.stringify({ client_email: 'app@example.com', private_key: privateKey }))
    const { getGoogleChatAccessToken } = await import('@/lib/google-chat/auth')

    expect(await getGoogleChatAccessToken()).toBeNull()
    expect(timeout.mock.calls).toEqual([[10_000]])
    expect(sockets).toHaveLength(1)
  })
})
