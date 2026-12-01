// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'

const { auth, redirect, loginWithProvider, cookieJar } = vi.hoisted(() => ({
  auth: vi.fn(),
  redirect: vi.fn(),
  loginWithProvider: vi.fn(),
  cookieJar: new Map<string, string>(),
}))

vi.mock('@/auth', () => ({ auth }))
vi.mock('next/navigation', () => ({ redirect }))
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => (cookieJar.has(name) ? { name, value: cookieJar.get(name) } : undefined),
  }),
}))
// The sign-in form's server action pulls in the full auth stack; the page only
// needs the form to render.
vi.mock('@/lib/actions/auth', () => ({ loginWithProvider }))
vi.mock('@/lib/auth/providers', () => ({
  configuredSignInProviders: () => [{ id: 'google', label: 'Google' }],
}))

import LoginPage from '@/app/login/page'
import { RETURNING_VISITOR_COOKIE, signReturningVisitor } from '@/lib/auth/returning-visitor'

const SECRET = '<test-signing-secret-of-sufficient-length>'
const WELCOME_BACK = /welcome back/i
const TRIAL_PITCH = /power up your community/i

const IDLE_NOTICE = /you were signed out after a period of inactivity/i

async function renderLogin(params: Record<string, string>) {
  const element = await LoginPage({ searchParams: Promise.resolve(params) })
  return render(element)
}

beforeEach(() => {
  auth.mockReset().mockResolvedValue(null)
  redirect.mockReset()
  loginWithProvider.mockReset()
  cookieJar.clear()
  vi.stubEnv('AUTH_SECRET', SECRET)
})

async function markReturning() {
  cookieJar.set(RETURNING_VISITOR_COOKIE, (await signReturningVisitor(SECRET))!)
}

describe('Login page idle sign-out notice', () => {
  it('explains the sign-out when the idle timer sent the visitor here', async () => {
    await renderLogin({ signedOut: 'idle' })
    const notice = screen.getByRole('status')
    expect(notice.textContent).toMatch(IDLE_NOTICE)
    expect(notice.textContent).toMatch(/sign in again to continue/i)
    // The sign-in button is still offered alongside the notice.
    expect(screen.getByRole('button', { name: /sign in with google/i })).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(redirect).not.toHaveBeenCalled()
  })

  it('shows no notice on an ordinary visit', async () => {
    await renderLogin({})
    expect(screen.queryByRole('status')).toBeNull()
    expect(screen.queryByText(IDLE_NOTICE)).toBeNull()
    expect(screen.getByRole('button', { name: /sign in with google/i })).toBeTruthy()
  })

  it('shows the sign-in error instead of the notice when both are present', async () => {
    await renderLogin({ signedOut: 'idle', error: 'OAuthCallback' })
    expect(screen.queryByRole('status')).toBeNull()
    expect(screen.queryByText(IDLE_NOTICE)).toBeNull()
    expect(screen.getByRole('alert').textContent).toMatch(/sign-in was cancelled or failed/i)
  })

  it.each(['true', 'manual', 'IDLE', ''])(
    'shows no notice for signedOut=%j, which the idle timer never sends',
    async (value) => {
      await renderLogin({ signedOut: value })
      expect(screen.queryByRole('status')).toBeNull()
      expect(screen.queryByText(IDLE_NOTICE)).toBeNull()
    },
  )
})

describe('Login page for a returning browser', () => {
  it('shows the plain sign-in screen instead of the trial pitch', async () => {
    await markReturning()
    await renderLogin({})
    expect(screen.getByRole('heading', { name: WELCOME_BACK })).toBeTruthy()
    expect(screen.queryByText(TRIAL_PITCH)).toBeNull()
    expect(screen.getByRole('button', { name: /sign in with google/i })).toBeTruthy()
  })

  it('still explains an idle sign-out on the plain sign-in screen', async () => {
    await markReturning()
    await renderLogin({ signedOut: 'idle' })
    expect(screen.getByRole('heading', { name: WELCOME_BACK })).toBeTruthy()
    expect(screen.getByRole('status').textContent).toMatch(IDLE_NOTICE)
  })

  it('shows a sign-in error on the plain sign-in screen', async () => {
    await markReturning()
    await renderLogin({ error: 'OAuthCallback' })
    expect(screen.getByRole('alert').textContent).toMatch(/sign-in was cancelled or failed/i)
  })

  it('links to the trial page, keeping where the visitor was headed', async () => {
    await markReturning()
    await renderLogin({ callbackUrl: '/dashboard/settings' })
    const link = screen.getByRole('link', { name: /start a free trial/i })
    expect(link.getAttribute('href')).toBe('/login?new=1&callbackUrl=%2Fdashboard%2Fsettings')
  })

  it('gives every link on the plain sign-in screen a tap target at least 44px tall', async () => {
    await markReturning()
    await renderLogin({})
    for (const name of [/start a free trial/i, /terms of service/i, /privacy policy/i, /^docs$/i]) {
      const link = screen.getByRole('link', { name })
      expect(link.className, String(name)).toContain('min-h-11')
      expect(link.className, String(name)).toContain('inline-flex')
    }
  })

  it('shows the trial pitch when asked for it', async () => {
    await markReturning()
    await renderLogin({ new: '1' })
    expect(screen.getByText(TRIAL_PITCH)).toBeTruthy()
    expect(screen.queryByRole('heading', { name: WELCOME_BACK })).toBeNull()
  })

  it('shows the trial pitch for a hand-set marker', async () => {
    cookieJar.set(RETURNING_VISITOR_COOKIE, '1')
    await renderLogin({})
    expect(screen.getByText(TRIAL_PITCH)).toBeTruthy()
    expect(screen.queryByRole('heading', { name: WELCOME_BACK })).toBeNull()
  })

  it('shows the trial pitch when no auth secret is configured', async () => {
    await markReturning()
    vi.stubEnv('AUTH_SECRET', '')
    await renderLogin({})
    expect(screen.getByText(TRIAL_PITCH)).toBeTruthy()
  })
})
