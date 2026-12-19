// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'

const h = vi.hoisted(() => {
  class RedirectError extends Error {
    constructor(public url: string) {
      super(`NEXT_REDIRECT:${url}`)
    }
  }
  return {
    RedirectError,
    auth: vi.fn(),
    getDb: vi.fn(),
    dbRows: [] as Array<{ termsAcceptedAt: Date | null }>,
    deploymentMode: 'cloud' as 'cloud' | 'self-hosted',
    acceptTerms: vi.fn(),
    confirmSignup: vi.fn(),
    cancelSignup: vi.fn(),
  }
})

vi.mock('@/auth', () => ({ auth: h.auth }))
vi.mock('@/lib/db/drizzle', () => ({ getDb: h.getDb }))
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new h.RedirectError(url)
  },
}))
vi.mock('@/lib/billing/plans', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/billing/plans')>()),
  TRIAL_DAYS: 14,
  getDeploymentMode: () => h.deploymentMode,
}))
vi.mock('@/lib/site', () => ({
  MARKETING_URL: 'https://answerloops.com',
  marketingSiteEnabled: () => true,
}))
vi.mock('@/lib/actions/terms', () => ({
  acceptTerms: h.acceptTerms,
  confirmSignup: h.confirmSignup,
  cancelSignup: h.cancelSignup,
}))
vi.mock('@/components/logo', () => ({ Logo: () => <span>answerLoops</span> }))

import AcceptTermsPage from '@/app/accept-terms/page'

function dbChain() {
  const chain = {
    select: () => chain,
    from: () => chain,
    where: () => chain,
    limit: () => Promise.resolve(h.dbRows),
  }
  return chain
}

async function renderPage(params: { callbackUrl?: string } = {}) {
  const element = await AcceptTermsPage({ searchParams: Promise.resolve(params) })
  return render(element)
}

async function redirectTarget(params: { callbackUrl?: string } = {}): Promise<string> {
  try {
    await AcceptTermsPage({ searchParams: Promise.resolve(params) })
  } catch (err) {
    if (err instanceof h.RedirectError) return err.url
    throw err
  }
  throw new Error('expected the page to redirect')
}

const pendingSession = {
  user: { id: '0', email: 'new.person@example.com' },
  pendingSignup: { email: 'new.person@example.com' },
}
const existingSession = { user: { id: '42', email: 'member@example.com' } }

beforeEach(() => {
  h.auth.mockReset()
  h.getDb.mockReset().mockImplementation(dbChain)
  h.dbRows = []
  h.deploymentMode = 'cloud'
})

describe('AcceptTermsPage', () => {
  it('sends someone with no session to sign in', async () => {
    h.auth.mockResolvedValue(null)
    expect(await redirectTarget()).toBe('/login')
    expect(h.getDb).not.toHaveBeenCalled()
  })

  describe('with a pending sign-up', () => {
    it('asks whether to create the account, names the address, and offers a way out', async () => {
      h.auth.mockResolvedValue(pendingSession)
      await renderPage({ callbackUrl: '/invite/abc' })
      expect(screen.getByRole('heading', { name: 'Create your answerLoops account?' })).toBeTruthy()
      expect(screen.getByText('new.person@example.com')).toBeTruthy()
      expect(screen.getByRole('button', { name: 'Create account and start free trial' })).toBeTruthy()
      expect(screen.getByRole('button', { name: 'Use a different account' })).toBeTruthy()
      expect(screen.queryByText(/one last step/i)).toBeNull()
      expect(screen.queryByRole('link', { name: /not you/i })).toBeNull()
    })

    it('does not touch the database, since no account exists yet', async () => {
      h.auth.mockResolvedValue(pendingSession)
      await renderPage()
      expect(h.getDb).not.toHaveBeenCalled()
    })

    it('offers plain account creation on a self-hosted install with no trial', async () => {
      h.deploymentMode = 'self-hosted'
      h.auth.mockResolvedValue(pendingSession)
      await renderPage()
      expect(screen.getByRole('button', { name: 'Create account' })).toBeTruthy()
      expect(screen.queryByRole('button', { name: /free trial/i })).toBeNull()
    })
  })

  describe('with an existing account', () => {
    it('sends someone who already accepted on to their safe destination', async () => {
      h.auth.mockResolvedValue(existingSession)
      h.dbRows = [{ termsAcceptedAt: new Date('2026-01-01T00:00:00Z') }]
      expect(await redirectTarget({ callbackUrl: '/invite/abc' })).toBe('/invite/abc')
      expect(h.getDb).toHaveBeenCalled()
    })

    it('falls back to the dashboard when the destination is off-site', async () => {
      h.auth.mockResolvedValue(existingSession)
      h.dbRows = [{ termsAcceptedAt: new Date('2026-01-01T00:00:00Z') }]
      expect(await redirectTarget({ callbackUrl: '//evil.example.com' })).toBe('/dashboard')
    })

    it('asks someone who has not accepted to accept, without offering to create an account', async () => {
      h.auth.mockResolvedValue(existingSession)
      h.dbRows = [{ termsAcceptedAt: null }]
      await renderPage()
      expect(screen.getByRole('heading', { name: 'One last step' })).toBeTruthy()
      expect(screen.getByRole('button', { name: 'Start my free trial' })).toBeTruthy()
      expect(screen.getByText(/signed in as member@example.com/i)).toBeTruthy()
      expect(screen.getByRole('link', { name: 'Not you?' })).toBeTruthy()
      expect(screen.queryByRole('button', { name: /create account/i })).toBeNull()
      expect(screen.queryByRole('button', { name: 'Use a different account' })).toBeNull()
    })

    it('uses the no-trial wording on a self-hosted install', async () => {
      h.deploymentMode = 'self-hosted'
      h.auth.mockResolvedValue(existingSession)
      await renderPage()
      expect(screen.getByRole('heading', { name: 'Before you continue' })).toBeTruthy()
      expect(screen.getByRole('button', { name: 'Continue' })).toBeTruthy()
    })
  })
})
