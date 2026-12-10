import { beforeEach, describe, expect, it, vi } from 'vitest'

// The server actions on the confirm step for a brand-new sign-in: the terms are
// required, the account is created through the session update (never from
// browser input), a failed creation is reported rather than redirected, and
// backing out signs the person out.

type Session = { user?: { id: string; email: string }; pendingSignup?: { email: string; name: string | null } } | null

const h = vi.hoisted(() => ({
  session: null as unknown,
  updated: null as unknown,
  auth: vi.fn(),
  unstableUpdate: vi.fn(),
  signOut: vi.fn(),
  record: vi.fn(),
  redirect: vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`)
  }),
}))

vi.mock('next/navigation', () => ({ redirect: h.redirect }))
vi.mock('@/auth', () => ({ auth: h.auth, unstable_update: h.unstableUpdate, signOut: h.signOut }))
vi.mock('@/lib/auth/terms-acceptance', () => ({ recordTermsAndStartTrial: h.record }))

import { cancelSignup, confirmSignup } from '@/lib/actions/terms'

const pendingSession: Session = { user: { id: '', email: 'new@example.test' }, pendingSignup: { email: 'new@example.test', name: 'New' } }
const accountSession: Session = { user: { id: '41', email: 'member@example.test' } }

beforeEach(() => {
  h.auth.mockReset().mockImplementation(async () => h.session)
  h.session = pendingSession
  h.unstableUpdate.mockReset().mockResolvedValue({ user: { id: '52', email: 'new@example.test' } })
  h.signOut.mockReset().mockResolvedValue(undefined)
  h.record.mockReset().mockResolvedValue(true)
  h.redirect.mockClear()
})

describe('confirmSignup', () => {
  it('refuses without the terms and creates nothing', async () => {
    expect(await confirmSignup({ terms: false, marketing: true })).toMatchObject({ error: expect.stringMatching(/accept/i) })
    expect(await confirmSignup({ terms: 'true' as unknown as boolean, marketing: true })).toMatchObject({ error: expect.any(String) })
    expect(h.unstableUpdate).not.toHaveBeenCalled()
    expect(h.record).not.toHaveBeenCalled()
  })

  it('sends a signed-out caller to sign in', async () => {
    h.session = null
    await expect(confirmSignup({ terms: true, marketing: false })).rejects.toThrow('NEXT_REDIRECT:/login')
    expect(h.unstableUpdate).not.toHaveBeenCalled()
  })

  it('asks the session update to create the account with only the product-updates choice', async () => {
    await expect(confirmSignup({ terms: true, marketing: true })).rejects.toThrow('NEXT_REDIRECT:/dashboard')
    expect(h.unstableUpdate).toHaveBeenCalledOnce()
    expect(h.unstableUpdate).toHaveBeenCalledWith({ confirmSignup: { marketing: true } })
    expect(h.record).not.toHaveBeenCalled()
  })

  it('sends marketing false for anything but a literal true', async () => {
    await expect(confirmSignup({ terms: true, marketing: 'yes' as unknown as boolean })).rejects.toThrow('NEXT_REDIRECT')
    expect(h.unstableUpdate).toHaveBeenCalledWith({ confirmSignup: { marketing: false } })
  })

  it('reports an error and does not redirect when the session is still pending afterwards', async () => {
    h.unstableUpdate.mockResolvedValue(pendingSession)
    const out = await confirmSignup({ terms: true, marketing: false, callbackUrl: '/tickets' })
    expect(out).toMatchObject({ error: expect.stringMatching(/could not create your account/i) })
    expect(h.redirect).not.toHaveBeenCalled()
  })

  it('reports an error when the update returns no session', async () => {
    h.unstableUpdate.mockResolvedValue(null)
    expect(await confirmSignup({ terms: true, marketing: false })).toMatchObject({ error: expect.any(String) })
    expect(h.redirect).not.toHaveBeenCalled()
  })

  it('carries the person on to a same-site callback once the account exists', async () => {
    await expect(confirmSignup({ terms: true, marketing: false, callbackUrl: '/tickets?x=1' }))
      .rejects.toThrow('NEXT_REDIRECT:/tickets?x=1')
  })

  it.each(['https://evil.test/x', '//evil.test', '/accept-terms'])('falls back to the dashboard for callback %s', async (callbackUrl) => {
    await expect(confirmSignup({ terms: true, marketing: false, callbackUrl })).rejects.toThrow('NEXT_REDIRECT:/dashboard')
  })

  it('records the terms like acceptTerms for a session that already has an account', async () => {
    h.session = accountSession
    await expect(confirmSignup({ terms: true, marketing: true, callbackUrl: '/invite/abc' })).rejects.toThrow('NEXT_REDIRECT:/invite/abc')
    expect(h.record).toHaveBeenCalledWith({ userId: 41, marketing: true, trigger: 'existing-account' })
    expect(h.unstableUpdate).not.toHaveBeenCalled()
  })

  it('sends an existing account whose user row is gone to sign in, like acceptTerms', async () => {
    h.session = accountSession
    h.record.mockResolvedValue(false)
    await expect(confirmSignup({ terms: true, marketing: false })).rejects.toThrow('NEXT_REDIRECT:/login')
  })
})

describe('cancelSignup', () => {
  it('signs the person out back to the login page and creates nothing', async () => {
    await cancelSignup()
    expect(h.signOut).toHaveBeenCalledWith({ redirectTo: '/login' })
    expect(h.unstableUpdate).not.toHaveBeenCalled()
    expect(h.record).not.toHaveBeenCalled()
  })
})
