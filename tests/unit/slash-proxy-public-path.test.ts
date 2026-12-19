import { describe, it, expect, vi, beforeAll } from 'vitest'
import { NextRequest } from 'next/server'

// The Discord bot calls /api/slash/ask and /api/slash/summarize with its own
// bot credential and no browser session. The session proxy (auth.ts's
// `authorized` callback, exported as the Next proxy) must let those requests
// through to the route, which does its own credential check. These tests run
// the real callback, captured from the NextAuth config, rather than reading
// the PUBLIC_PATHS literal.

const h = vi.hoisted(() => ({
  config: null as null | { callbacks: { authorized: (args: unknown) => Promise<unknown> } },
  resolveOrgAccess: vi.fn(),
}))

vi.mock('next-auth', () => ({
  default: (cfg: typeof h.config) => {
    h.config = cfg
    return { handlers: {}, signIn: vi.fn(), signOut: vi.fn(), auth: vi.fn(), unstable_update: vi.fn() }
  },
}))
vi.mock('next-auth/providers/google', () => ({ default: {} }))
vi.mock('@/lib/db/drizzle', () => ({ getDb: vi.fn(() => { throw new Error('no db in this test') }) }))
vi.mock('@/lib/auth/membership', () => ({
  resolveOrgAccess: h.resolveOrgAccess,
  resolveOrgIdForSessionUpdate: vi.fn(),
}))
vi.mock('@/lib/billing/access', () => ({ orgHasProductAccess: vi.fn(), isAccessExempt: vi.fn(() => false) }))
vi.mock('@/lib/auth/signup', () => ({ beginTrial: vi.fn() }))

async function authorized(pathname: string) {
  const request = new NextRequest(`http://app.test${pathname}`, {
    method: 'POST',
    headers: { host: 'app.test', 'content-type': 'application/json' },
    body: JSON.stringify({ question: 'How do I reset it?', channel_id: 'c1', guild_id: '200000000000000001' }),
  })
  return h.config!.callbacks.authorized({ request, auth: null })
}

beforeAll(async () => {
  await import('@/auth')
  expect(h.config?.callbacks?.authorized, 'auth.ts must pass an authorized callback to NextAuth').toBeTypeOf('function')
})

describe('session proxy on the slash command endpoints', () => {
  it.each(['/api/slash/ask', '/api/slash/summarize'])(
    'lets an unauthenticated bot request to %s through to the route',
    async (pathname) => {
      const result = await authorized(pathname)
      expect(result).toBe(true)
      expect(h.resolveOrgAccess).not.toHaveBeenCalled()
    },
  )

  it('still requires a session for a sibling API path that only shares the prefix', async () => {
    const result = await authorized('/api/slashx')
    expect(result).toBeInstanceOf(Response)
    expect((result as Response).status).toBe(401)
  })

  it('still requires a session for a non-public API route', async () => {
    const result = await authorized('/api/tickets')
    expect(result).toBeInstanceOf(Response)
    expect((result as Response).status).toBe(401)
  })
})
