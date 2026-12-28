import { randomBytes } from 'node:crypto'
import { NextRequest } from 'next/server'
import type { NextAuthConfig } from 'next-auth'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

// Signing in with an identity that has no account must not create one. These
// tests run the real jwt, session and authorized callbacks from auth.ts,
// captured from the NextAuth config, with the account lookup and creation
// mocked, and pin how a pending sign-up is held, confirmed and gated.

const h = vi.hoisted(() => ({
  config: undefined as NextAuthConfig | undefined,
  provision: vi.fn(),
  completeSignup: vi.fn(),
  cookie: vi.fn(),
  resolveOrgAccess: vi.fn(),
  resolveOrgIdForSessionUpdate: vi.fn(),
  orgRows: [] as { onboardedAt: string | null }[],
  logError: vi.fn(),
}))

vi.mock('next-auth', () => ({
  default: (config: NextAuthConfig) => {
    h.config = config
    return { handlers: {}, signIn: vi.fn(), signOut: vi.fn(), auth: vi.fn(), unstable_update: vi.fn() }
  },
}))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: h.cookie }) }))
vi.mock('next-auth/providers/google', () => ({ default: {} }))
vi.mock('@/lib/auth/provision', () => ({ provisionUser: h.provision }))
vi.mock('@/lib/auth/pending-signup', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth/pending-signup')>()),
  completeSignup: h.completeSignup,
}))
vi.mock('@/lib/auth/membership', () => ({
  resolveOrgAccess: h.resolveOrgAccess,
  resolveOrgIdForSessionUpdate: h.resolveOrgIdForSessionUpdate,
}))
vi.mock('@/lib/billing/access', () => ({ orgHasProductAccess: vi.fn(async () => true), isAccessExempt: vi.fn(() => false) }))
vi.mock('@/lib/auth/signup', () => ({ beginTrial: vi.fn() }))
vi.mock('@/lib/db/drizzle', () => ({
  getDb: () => ({ select: () => ({ from: () => ({ where: () => ({ limit: async () => h.orgRows }) }) }) }),
}))
vi.mock('@/lib/logger', () => ({ logger: { error: h.logError, warn: vi.fn(), info: vi.fn(), debug: vi.fn() } }))

type Token = Record<string, unknown>
type Callbacks = Required<NonNullable<NextAuthConfig['callbacks']>>

const account = { provider: 'github', providerAccountId: '1234', type: 'oauth' as const }
const user = { id: 'provider-user', email: 'New.Person@Example.test', name: 'New Person', image: 'https://example.test/a.png' }
const pendingIdentity = {
  email: 'new.person@example.test',
  name: 'New Person',
  image: 'https://example.test/a.png',
  provider: 'github',
  providerAccountId: '1234',
}

let cb: Callbacks

beforeAll(async () => {
  await import('@/auth')
  cb = h.config!.callbacks as Callbacks
  expect(cb.jwt).toBeTypeOf('function')
  expect(cb.session).toBeTypeOf('function')
  expect(cb.authorized).toBeTypeOf('function')
})

beforeEach(() => {
  vi.stubEnv('AUTH_SECRET', '<test-auth-secret>')
  vi.stubEnv('APP_URL', '')
  vi.stubEnv('NEXT_PUBLIC_APP_URL', '')
  h.provision.mockReset()
  h.completeSignup.mockReset()
  h.cookie.mockReset()
  vi.stubEnv('SIGNUP_CONTEXT_KEY', '')
  h.resolveOrgAccess.mockReset().mockResolvedValue({ status: 'ok', termsAcceptedAt: '2026-01-01', onboardedAt: '2026-01-01' })
  h.resolveOrgIdForSessionUpdate.mockReset().mockResolvedValue(null)
  h.logError.mockReset()
  h.orgRows = [{ onboardedAt: '2026-01-01' }]
})

afterEach(() => {
  vi.unstubAllEnvs()
})

const jwt = (args: Record<string, unknown>) => cb.jwt(args as Parameters<Callbacks['jwt']>[0]) as Promise<Token>

async function signInJwt(token: Token = {}) {
  return jwt({ token, user, account, trigger: 'signIn', isNewUser: false })
}

describe('jwt callback on sign-in', () => {
  it('holds a brand-new identity as a pending sign-up and asks provisioning not to create anything', async () => {
    h.provision.mockResolvedValue(null)

    const token = await signInJwt({ userId: '99', orgId: 5, onboarded: true })

    expect(h.provision).toHaveBeenCalledWith(
      user.email, user.name, user.image, 'github', '1234', { createIfMissing: false },
    )
    expect(token.pendingSignup).toEqual(pendingIdentity)
    expect(token).not.toHaveProperty('userId')
    expect(token).not.toHaveProperty('orgId')
    expect(token).not.toHaveProperty('onboarded')
    expect(h.completeSignup).not.toHaveBeenCalled()
  })

  it('resolves an existing identity to its account and clears any pending sign-up', async () => {
    h.provision.mockResolvedValue({ userId: 41, orgId: 17 })

    const token = await signInJwt({ pendingSignup: pendingIdentity })

    expect(h.provision).toHaveBeenCalledWith(
      user.email, user.name, user.image, 'github', '1234', { createIfMissing: false },
    )
    expect(token).toMatchObject({ userId: '41', orgId: 17, onboarded: true })
    expect(token).not.toHaveProperty('pendingSignup')
  })

  it('refuses a sign-in whose identity is incomplete instead of holding a pending sign-up', async () => {
    h.provision.mockResolvedValue(null)
    await expect(jwt({
      token: {}, user: { ...user, email: '   ' }, account, trigger: 'signIn', isNewUser: false,
    })).rejects.toThrow()
  })
})

describe('jwt callback on a session update while pending', () => {
  it('creates the account for the identity in the token when the confirm step asks', async () => {
    h.completeSignup.mockResolvedValue({ userId: 52, orgId: 23 })

    const token = await jwt({
      token: { pendingSignup: pendingIdentity },
      trigger: 'update',
      session: { confirmSignup: { marketing: true } },
    })

    expect(h.completeSignup).toHaveBeenCalledOnce()
    expect(h.completeSignup).toHaveBeenCalledWith(pendingIdentity, { marketing: true })
    expect(token).toMatchObject({ userId: '52', orgId: 23 })
    expect(token).not.toHaveProperty('pendingSignup')
    expect(h.provision).not.toHaveBeenCalled()
  })

  it('ignores any identity or org the payload tries to supply', async () => {
    h.completeSignup.mockResolvedValue({ userId: 52, orgId: 23 })

    const token = await jwt({
      token: { pendingSignup: pendingIdentity },
      trigger: 'update',
      session: {
        confirmSignup: { marketing: 'yes', email: 'someone-else@example.test', providerAccountId: '9999', provider: 'google' },
        email: 'someone-else@example.test',
        providerAccountId: '9999',
        pendingSignup: { ...pendingIdentity, email: 'someone-else@example.test', providerAccountId: '9999' },
        orgId: 1,
        onboarded: true,
      },
    })

    expect(h.completeSignup).toHaveBeenCalledWith(pendingIdentity, { marketing: false })
    expect(h.resolveOrgIdForSessionUpdate).not.toHaveBeenCalled()
    expect(token).toMatchObject({ userId: '52', orgId: 23 })
    expect(token).not.toHaveProperty('onboarded')
  })

  it('uses the server cookie for signup context and ignores context in the update payload', async () => {
    vi.stubEnv('SIGNUP_CONTEXT_KEY', randomBytes(32).toString('base64url'))
    h.cookie.mockReturnValue({ value: '<cookie-context>' })
    h.completeSignup.mockResolvedValue({ userId: 52, orgId: 23 })
    await jwt({
      token: { pendingSignup: pendingIdentity },
      trigger: 'update',
      session: { confirmSignup: { marketing: false, signupContext: '<payload-context>' } },
    })
    expect(h.cookie).toHaveBeenCalledWith('answerloops-signup-context')
    expect(h.completeSignup).toHaveBeenCalledWith(pendingIdentity, { marketing: false }, '<cookie-context>')
  })

  it('keeps the session pending, logs, and does not throw when creating the account fails', async () => {
    h.completeSignup.mockRejectedValue(new Error('database unavailable'))

    const token = await jwt({
      token: { pendingSignup: pendingIdentity },
      trigger: 'update',
      session: { confirmSignup: { marketing: false } },
    })

    expect(token.pendingSignup).toEqual(pendingIdentity)
    expect(token).not.toHaveProperty('userId')
    expect(token).not.toHaveProperty('orgId')
    expect(h.logError).toHaveBeenCalledWith(
      expect.stringMatching(/confirmed sign-up/), expect.objectContaining({ module: 'auth' }),
    )
  })

  it('changes nothing for an update without a confirm request, including an org switch', async () => {
    h.resolveOrgIdForSessionUpdate.mockResolvedValue(7)
    const before = { pendingSignup: pendingIdentity }

    const token = await jwt({ token: { ...before }, trigger: 'update', session: { orgId: 7, onboarded: true } })
    const bare = await jwt({ token: { ...before }, trigger: 'update', session: undefined })

    expect(token).toEqual(before)
    expect(bare).toEqual(before)
    expect(h.completeSignup).not.toHaveBeenCalled()
    expect(h.resolveOrgIdForSessionUpdate).not.toHaveBeenCalled()
  })

  it('does not treat a confirm payload as a request when the session is not pending', async () => {
    const token = await jwt({
      token: { userId: '41', orgId: 17 },
      trigger: 'update',
      session: { confirmSignup: { marketing: true } },
    })
    expect(h.completeSignup).not.toHaveBeenCalled()
    expect(token).toMatchObject({ userId: '41', orgId: 17 })
  })
})

describe('session callback', () => {
  const session = (token: Token) => cb.session({
    session: { user: { id: 'from-provider', email: 'x@example.test' }, expires: '2099-01-01' },
    token,
  } as unknown as Parameters<Callbacks['session']>[0]) as unknown as Record<string, unknown> & { user: { id: string } }

  it('exposes only the email and name of a pending sign-up, and no user id', async () => {
    const out = await session({ pendingSignup: pendingIdentity, sub: 'provider-sub' })
    expect(out.pendingSignup).toEqual({ email: pendingIdentity.email, name: pendingIdentity.name })
    expect(out.user.id).toBe('')
  })

  it('carries the account id and no pending marker for an existing account', async () => {
    const out = await session({ userId: '41', orgId: 17, onboarded: true })
    expect(out.user.id).toBe('41')
    expect(out).toMatchObject({ orgId: 17, onboarded: true })
    expect(out).not.toHaveProperty('pendingSignup')
  })
})

describe('authorized callback for a pending sign-up', () => {
  const pendingSession = { user: { id: '', email: pendingIdentity.email }, pendingSignup: { email: pendingIdentity.email, name: 'New Person' } }
  const accountSession = { user: { id: '41', email: 'member@example.test' }, orgId: 17, onboarded: true }

  async function authorized(path: string, session: unknown) {
    const request = new NextRequest(`http://app.test${path}`, { headers: { host: 'app.test' } })
    return cb.authorized({ request, auth: session } as unknown as Parameters<Callbacks['authorized']>[0])
  }

  it('lets the session reach the confirm step', async () => {
    expect(await authorized('/accept-terms', pendingSession)).toBe(true)
    expect(h.resolveOrgAccess).not.toHaveBeenCalled()
  })

  it('answers API calls with 403 instead of reaching any route', async () => {
    const res = await authorized('/api/tickets', pendingSession) as Response
    expect(res).toBeInstanceOf(Response)
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: 'Account not created yet' })
    expect(h.resolveOrgAccess).not.toHaveBeenCalled()
  })

  it('sends any other page to the confirm step, carrying where the person was headed', async () => {
    const res = await authorized('/tickets?x=1', pendingSession) as Response
    expect(res.status).toBeGreaterThanOrEqual(300)
    expect(res.status).toBeLessThan(400)
    expect(res.headers.get('location')).toBe('http://app.test/accept-terms?callbackUrl=%2Ftickets%3Fx%3D1')
    expect(h.resolveOrgAccess).not.toHaveBeenCalled()
  })

  it('sends the dashboard to the confirm step without a callbackUrl', async () => {
    const res = await authorized('/dashboard', pendingSession) as Response
    expect(res.headers.get('location')).toBe('http://app.test/accept-terms')
  })

  it('does not stamp the returning-visitor cookie for a pending session on a public page', async () => {
    const res = await authorized('/pricing', pendingSession)
    expect(res).toBe(true)
  })

  it('still stamps the returning-visitor cookie for a signed-in account on a public page', async () => {
    const res = await authorized('/pricing', accountSession)
    expect(res).toBeInstanceOf(Response)
    expect((res as Response).headers.getSetCookie().some((c) => c.startsWith('al_returning='))).toBe(true)
  })

  it('still runs the org access check for a session with an account', async () => {
    const res = await authorized('/tickets', accountSession)
    if (res instanceof Response) expect(res.headers.get('location')).toBeNull()
    expect(h.resolveOrgAccess).toHaveBeenCalledWith('41', 17)
  })
})
