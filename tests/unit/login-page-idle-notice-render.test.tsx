// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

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

import LoginPage from '@/app/login/page'
import { RETURNING_VISITOR_COOKIE, RETURNING_VISITOR_MAX_AGE, signReturningVisitor } from '@/lib/auth/returning-visitor'

const SECRET = '<test-signing-secret-of-sufficient-length>'
const WELCOME_BACK = /welcome back/i
const TRIAL_PITCH = /give your community the answers they need/i

const IDLE_NOTICE = /you were signed out after a period of inactivity/i

async function renderLogin(params: Record<string, string>) {
  const element = await LoginPage({ searchParams: Promise.resolve(params) })
  return render(element)
}

beforeEach(() => {
  auth.mockReset().mockResolvedValue(null)
  redirect.mockReset()
  loginWithProvider.mockReset().mockResolvedValue(undefined)
  cookieJar.clear()
  vi.stubEnv('AUTH_SECRET', SECRET)
  vi.stubEnv('AUTH_GOOGLE_ID', '<test-google-client-id>')
  vi.stubEnv('AUTH_GOOGLE_SECRET', '<test-google-client-secret>')
  vi.stubEnv('AUTH_GITHUB_ID', '')
  vi.stubEnv('AUTH_GITHUB_SECRET', '')
})

afterEach(() => vi.unstubAllEnvs())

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

  it('shows the trial pitch for an expired signed marker', async () => {
    const issuedAt = Math.floor(Date.now() / 1000) - RETURNING_VISITOR_MAX_AGE - 1
    cookieJar.set(RETURNING_VISITOR_COOKIE, (await signReturningVisitor(SECRET, issuedAt))!)
    await renderLogin({})
    expect(screen.getByText(TRIAL_PITCH)).toBeTruthy()
    expect(screen.queryByRole('heading', { name: WELCOME_BACK })).toBeNull()
  })

  it('keeps promotion links on the trial screen', async () => {
    await markReturning()
    await renderLogin({ code: 'COMMUNITY' })
    expect(screen.getByText(TRIAL_PITCH)).toBeTruthy()
    expect(screen.queryByRole('heading', { name: WELCOME_BACK })).toBeNull()
  })
})

const CONFIGURATIONS = [
  { name: 'both providers', googleId: true, googleSecret: true, githubId: true, githubSecret: true },
  { name: 'Google only', googleId: true, googleSecret: true, githubId: false, githubSecret: false },
  { name: 'GitHub only', googleId: false, googleSecret: false, githubId: true, githubSecret: true },
  { name: 'neither provider', googleId: false, googleSecret: false, githubId: false, githubSecret: false },
  { name: 'partial Google credentials', googleId: true, googleSecret: false, githubId: true, githubSecret: true },
  { name: 'partial GitHub credentials', googleId: true, googleSecret: true, githubId: false, githubSecret: true },
  { name: 'whitespace credentials', googleId: true, googleSecret: false, githubId: true, githubSecret: false },
]

describe.each(['new', 'returning'])('Provider configuration on the %s visitor screen', (variant) => {
  beforeEach(async () => {
    if (variant === 'returning') await markReturning()
  })

  describe.each(CONFIGURATIONS)('$name', (config) => {
    beforeEach(() => {
      vi.stubEnv('AUTH_GOOGLE_ID', config.googleId ? '<test-google-client-id>' : '')
      vi.stubEnv('AUTH_GOOGLE_SECRET', config.googleSecret ? '<test-google-client-secret>' : '  ')
      vi.stubEnv('AUTH_GITHUB_ID', config.githubId ? '<test-github-client-id>' : '')
      vi.stubEnv('AUTH_GITHUB_SECRET', config.githubSecret ? '<test-github-client-secret>' : '  ')
    })

    it.each([
      { error: 'GoogleAccountExists', label: 'Google' },
      { error: 'GitHubAccountExists', label: 'GitHub' },
    ])('offers an available method or administrator help for $error', async ({ error, label }) => {
      await renderLogin({ error })
      const googleConfigured = config.googleId && config.googleSecret
      const githubConfigured = config.githubId && config.githubSecret
      const available = label === 'Google' ? googleConfigured : githubConfigured
      const alert = screen.getByRole('alert')

      if (available) {
        expect(alert.textContent).toContain(`Please sign in with ${label}.`)
        expect(alert.textContent).not.toMatch(/administrator/i)
      } else {
        expect(alert.textContent).toMatch(/contact your deployment administrator/i)
        expect(alert.textContent).not.toMatch(/please sign in with/i)
      }
      expect(!!screen.queryByRole('button', { name: /sign in with google/i })).toBe(googleConfigured)
      expect(!!screen.queryByRole('button', { name: /sign in with github/i })).toBe(githubConfigured)
      expect(!!screen.queryByRole('heading', { name: WELCOME_BACK })).toBe(variant === 'returning')
      if (!googleConfigured && !githubConfigured) {
        expect(screen.getByText(/sign-in is not set up on this deployment/i)).toBeTruthy()
      }
    })
  })

  it('starts GitHub sign-in from the shared form', async () => {
    vi.stubEnv('AUTH_GITHUB_ID', '<test-github-client-id>')
    vi.stubEnv('AUTH_GITHUB_SECRET', '<test-github-client-secret>')
    await renderLogin({ callbackUrl: '/tickets' })
    fireEvent.click(screen.getByRole('button', { name: /sign in with github/i }))
    await waitFor(() => expect(loginWithProvider).toHaveBeenCalledWith('github'))
  })

  it('preserves the generic error and gives it precedence over idle notices', async () => {
    await renderLogin({ error: 'unknown-error', signedOut: 'idle' })
    expect(screen.getByRole('alert').textContent).toBe('Something went wrong. Try again.')
    expect(screen.queryByRole('status')).toBeNull()
  })

  it.each(['cloud', 'self-hosted'])('keeps the %s logo navigation', async (mode) => {
    vi.stubEnv('DEPLOYMENT_MODE', mode)
    await renderLogin({})
    const homeLink = screen.queryByRole('link', { name: 'answerLoops home' })
    if (mode === 'cloud') {
      expect(homeLink?.getAttribute('href')).toBe('https://answerloops.com')
    } else {
      expect(homeLink).toBeNull()
    }
  })
})
