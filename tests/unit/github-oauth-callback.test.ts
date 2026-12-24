import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import type { NextAuthConfig } from 'next-auth'
import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { logger } from '@/lib/logger'

const env = { AUTH_GITHUB_ID: '<test-client-id>', AUTH_GITHUB_SECRET: '<test-client-secret>' }
const app = vi.hoisted(() => ({
  config: undefined as NextAuthConfig | undefined,
  identity: vi.fn(),
  provision: vi.fn(),
  getDb: vi.fn(),
}))
vi.mock('next-auth', () => ({
  default: (config: NextAuthConfig) => {
    app.config = config
    return { handlers: {} }
  },
}))
vi.mock('@/lib/auth/identity', () => ({ verifyAccountIdentity: app.identity }))
vi.mock('@/lib/auth/provision', () => ({ provisionUser: app.provision }))
vi.mock('@/lib/db/drizzle', () => ({ getDb: app.getDb }))
vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } }))
const validProfile = { id: 1234, login: 'octocat', name: 'Mona', avatar_url: 'https://example.test/avatar' }
const validEmails = [{ email: 'mona@example.test', primary: true, verified: true }]

type Reply = () => Response | Promise<Response>
const json = (data: unknown, status = 200): Reply => () => Response.json(data, { status })
const networkFailure: Reply = () => { throw new TypeError('network unavailable') }
const timeout: Reply = () => { throw new DOMException('request timed out', 'TimeoutError') }
const invalidJson: Reply = () => new Response('{', { headers: { 'content-type': 'application/json' } })

// Load these once while the file is collected. Cold-loading them can take
// several seconds on a busy machine, and inside the first test that load
// counts against the test's 5s timeout. Later imports in this file reuse the
// packages loaded here.
await import('@/auth')

beforeEach(async () => {
  vi.resetModules()
  vi.stubEnv('AUTH_URL', 'https://auth.example.test')
  vi.stubEnv('AUTH_SECRET', '<test-auth-secret>')
  vi.stubEnv('AUTH_COOKIE_DOMAIN', '')
  vi.stubEnv('AUTH_GOOGLE_ID', '<test-google-client-id>')
  vi.stubEnv('AUTH_GOOGLE_SECRET', '<test-google-client-secret>')
  for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value)
  app.identity.mockReset().mockResolvedValue({ allowed: true })
  app.provision.mockReset().mockResolvedValue({ userId: 41, orgId: 17 })
  app.getDb.mockReset().mockReturnValue({
    select: () => ({ from: () => ({ where: () => ({ limit: async () => [{ onboardedAt: '2026-01-01' }] }) }) }),
  })
  vi.spyOn(logger, 'error').mockImplementation(() => {})
  await import('@/auth')
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

async function callback(profileReply: Reply, emailsReply: Reply) {
  const fetchMock = vi.fn(async (input: string | URL | Request) => {
    const url = input instanceof Request ? input.url : input.toString()
    if (url === 'https://github.com/login/oauth/access_token') {
      return Response.json({ access_token: '<test-access-token>', token_type: 'bearer' })
    }
    if (url === 'https://api.github.com/user') return profileReply()
    if (url === 'https://api.github.com/user/emails') return emailsReply()
    throw new Error('Unexpected external request')
  })
  vi.stubGlobal('fetch', fetchMock)
  const application = app.config!
  const signIn = vi.spyOn(application.callbacks!, 'signIn')
  const config = {
    ...application,
    secret: '<test-auth-secret>',
    basePath: '/api/auth',
    trustHost: true,
    logger: { error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
  } satisfies NextAuthConfig
  const require = createRequire(import.meta.url)
  const authRequire = createRequire(require.resolve('next-auth'))
  const { Auth } = await import(/* @vite-ignore */ pathToFileURL(authRequire.resolve('@auth/core')).href)
  const handlers = {
    GET: (request: Request): Promise<Response> => Auth(request, config),
    POST: (request: Request): Promise<Response> => Auth(request, config),
  }
  const jar = new Map<string, string>()
  function remember(response: Response) {
    for (const cookie of response.headers.getSetCookie()) {
      const [pair] = cookie.split(';')
      const index = pair.indexOf('=')
      jar.set(pair.slice(0, index), pair.slice(index + 1))
    }
  }
  function cookieHeader() { return [...jar].map(([key, value]) => `${key}=${value}`).join('; ') }
  const csrf = await handlers.GET(new NextRequest('https://auth.example.test/api/auth/csrf'))
  remember(csrf)
  const { csrfToken } = await csrf.json()
  const start = await handlers.POST(new NextRequest('https://auth.example.test/api/auth/signin/github', {
    method: 'POST', headers: { cookie: cookieHeader(), 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ csrfToken, callbackUrl: 'https://auth.example.test/dashboard' }),
  }))
  remember(start)
  expect(start.headers.get('location')).toMatch(/^https:\/\/github.com\/login\/oauth\/authorize\?/)
  expect(new URL(start.headers.get('location')!).searchParams.get('code_challenge')).toBeTruthy()
  const response = await handlers.GET(new NextRequest('https://auth.example.test/api/auth/callback/github?code=test-code', {
    headers: { cookie: cookieHeader() },
  }))
  remember(response)
  return {
    response, provision: app.provision, signIn, fetchMock,
    session: () => handlers.GET(new NextRequest('https://auth.example.test/api/auth/session', {
      headers: { cookie: cookieHeader() },
    })),
  }
}

describe('GitHub OAuth callback with the installed authentication library', () => {
  it('completes the real token/profile callback and establishes a session for a verified primary email', async () => {
    const { response, provision, signIn, session } = await callback(json(validProfile), json(validEmails))
    expect(response.headers.get('location')).toBe('https://auth.example.test/dashboard')
    expect(signIn).toHaveResolvedWith(true)
    expect(provision).toHaveBeenCalledOnce()
    expect(app.identity).toHaveBeenCalledWith({ provider: 'github', providerAccountId: '1234', email: 'mona@example.test' })
    expect(provision).toHaveBeenCalledWith('mona@example.test', 'Mona', 'https://example.test/avatar', 'github', '1234', { createIfMissing: false })
    expect(response.headers.getSetCookie().some((cookie) => cookie.includes('session-token='))).toBe(true)
    expect(await (await session()).json()).toMatchObject({ user: { id: '41' }, orgId: 17, onboarded: true })
  })

  it('accepts documented unverified secondary records without replacing the verified primary email', async () => {
    const { response, provision } = await callback(json(validProfile), json([
      { ...validEmails[0], visibility: 'public' },
      { email: 'secondary@example.test', primary: false, verified: false, visibility: null },
    ]))
    expect(response.headers.get('location')).toBe('https://auth.example.test/dashboard')
    expect(provision).toHaveBeenCalledWith('mona@example.test', 'Mona', 'https://example.test/avatar', 'github', '1234', { createIfMissing: false })
  })

  it('honors the application identity rejection without provisioning or creating a session', async () => {
    app.identity.mockResolvedValue({ allowed: false, redirectUrl: '/login?error=GoogleAccountExists' })
    const { response, provision } = await callback(json(validProfile), json(validEmails))
    expect(response.headers.get('location')).toBe('https://auth.example.test/login?error=GoogleAccountExists')
    expect(provision).not.toHaveBeenCalled()
    expect(response.headers.getSetCookie().some((cookie) => cookie.includes('session-token='))).toBe(false)
  })

  it('creates no session when application provisioning rejects a changed identity', async () => {
    app.provision.mockRejectedValue(new Error('Account identity changed during sign-in'))
    const { response, session } = await callback(json(validProfile), json(validEmails))
    expect(response.headers.get('location')).toMatch(/^https:\/\/auth\.example\.test\/login\?error=/)
    expect(app.provision).toHaveBeenCalledOnce()
    expect(response.headers.getSetCookie().some((cookie) => cookie.includes('session-token='))).toBe(false)
    expect(await (await session()).json()).toEqual(null)
  })

  it('uses the application Google signIn and jwt callbacks with a verified identity', async () => {
    const account = { provider: 'google', providerAccountId: 'google-sub', type: 'oidc' as const }
    const user = { id: 'provider-user', email: 'google@example.test', name: 'Google User', image: null }
    expect(await app.config!.callbacks!.signIn!({ user, account, profile: { sub: 'google-sub', email_verified: true } })).toBe(true)
    await app.config!.callbacks!.jwt!({ token: {}, user, account, trigger: 'signIn', isNewUser: false })
    expect(app.identity).toHaveBeenCalledWith({ provider: 'google', providerAccountId: 'google-sub', email: 'google@example.test' })
    expect(app.provision).toHaveBeenCalledWith('google@example.test', 'Google User', null, 'google', 'google-sub', { createIfMissing: false })
  })

  it('rejects an unverified Google email in the application signIn callback', async () => {
    expect(await app.config!.callbacks!.signIn!({
      user: { id: 'google-user', email: 'google@example.test' },
      account: { provider: 'google', providerAccountId: 'google-sub', type: 'oidc' },
      profile: { sub: 'google-sub', email_verified: false },
    })).toBe('/login?error=EmailNotVerified')
    expect(app.identity).not.toHaveBeenCalled()
    expect(app.provision).not.toHaveBeenCalled()
  })

  const failures: [string, Reply, Reply][] = [
    ['profile network failure', networkFailure, json(validEmails)],
    ['emails network failure', json(validProfile), networkFailure],
    ['profile timeout', timeout, json(validEmails)],
    ['emails timeout', json(validProfile), timeout],
    ['profile server failure', json({}, 500), json(validEmails)],
    ['emails server failure', json(validProfile), json({}, 500)],
    ['profile rate limit', json({}, 429), json(validEmails)],
    ['emails rate limit', json(validProfile), json({}, 403)],
    ['profile invalid JSON', invalidJson, json(validEmails)],
    ['emails invalid JSON', json(validProfile), invalidJson],
    ['profile null', json(null), json(validEmails)],
    ['profile array', json([]), json(validEmails)],
    ['profile missing ID', json({ login: 'octocat' }), json(validEmails)],
    ['profile malformed ID', json({ ...validProfile, id: '1234' }), json(validEmails)],
    ['profile zero ID', json({ ...validProfile, id: 0 }), json(validEmails)],
    ['profile fractional ID', json({ ...validProfile, id: 1.5 }), json(validEmails)],
    ['profile unsafe ID', json({ ...validProfile, id: Number.MAX_SAFE_INTEGER + 1 }), json(validEmails)],
    ['profile malformed name', json({ ...validProfile, name: {} }), json(validEmails)],
    ['profile malformed avatar', json({ ...validProfile, avatar_url: [] }), json(validEmails)],
    ['profile missing login', json({ id: 1234 }), json(validEmails)],
    ['emails invalid structure', json(validProfile), json({ email: 'mona@example.test' })],
    ['emails invalid records', json(validProfile), json([{ ...validEmails[0], verified: 'true' }])],
    ['emails invalid secondary record', json(validProfile), json([validEmails[0], { email: 'secondary@example.test', primary: false }])],
    ['emails malformed address', json(validProfile), json([{ ...validEmails[0], email: 'invalid' }])],
    ['emails multiple primary records', json(validProfile), json([validEmails[0], validEmails[0]])],
  ]
  it.each(failures)('%s redirects to the service error before provisioning or session creation', async (_name, profile, emails) => {
    const { response, provision, signIn } = await callback(profile, emails)
    expect(response.headers.get('location')).toBe('https://auth.example.test/login?error=GitHubApiError')
    expect(signIn).toHaveResolvedWith('/login?error=GitHubApiError')
    expect(provision).not.toHaveBeenCalled()
    expect(app.identity).not.toHaveBeenCalled()
    expect(app.getDb).not.toHaveBeenCalled()
    expect(response.headers.getSetCookie().some((cookie) => cookie.includes('session-token='))).toBe(false)
  })

  it.each([
    ['no emails', []],
    ['only secondary email', [{ ...validEmails[0], primary: false }]],
    ['unverified primary email', [{ ...validEmails[0], verified: false }]],
  ])('%s redirects to email verification without a session', async (_name, emails) => {
    const { response, provision } = await callback(json(validProfile), json(emails))
    expect(response.headers.get('location')).toBe('https://auth.example.test/login?error=EmailNotVerified')
    expect(provision).not.toHaveBeenCalled()
    expect(response.headers.getSetCookie().some((cookie) => cookie.includes('session-token='))).toBe(false)
  })
})
