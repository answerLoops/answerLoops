import { beforeEach, describe, expect, it, vi } from 'vitest'
import { safeReturnPath } from '@/lib/auth/return-path'

// The path a person returns to after signing in (lib/auth/return-path.ts), and
// how the sign-in and sign-out actions in lib/actions/auth.ts use it.

const signIn = vi.hoisted(() => vi.fn())
const signOut = vi.hoisted(() => vi.fn())
let currentReferer = ''

vi.mock('@/auth', () => ({ signIn, signOut }))
vi.mock('next/navigation', () => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`)
  }),
}))
vi.mock('next/headers', () => ({
  headers: async () => new Headers({ referer: currentReferer }),
}))

const UNUSUAL: Array<string | null | undefined> = [
  '//example.com',
  'https://example.com',
  '/\\example.com',
  '/%2F%2Fexample.com',
  '/.//example.com',
  '/%2E//example.com',
  '/%5Cexample.com',
  ' /tickets',
  '/tick\tets',
  '/tickets\n',
  '',
  null,
  undefined,
  'tickets',
]

describe('safeReturnPath', () => {
  it.each(UNUSUAL.map((v) => [v]))('returns null for %j', (value) => {
    expect(safeReturnPath(value)).toBeNull()
  })

  it('keeps a dashboard path with its query', () => {
    expect(safeReturnPath('/tickets?pastTarget=1')).toBe('/tickets?pastTarget=1')
  })

  it('keeps the query and the fragment', () => {
    expect(safeReturnPath('/checkout?plan=pro#x')).toBe('/checkout?plan=pro#x')
  })

  it('returns the normalised form of the path', () => {
    expect(safeReturnPath('/tickets/../kb?tab=canaries')).toBe('/kb?tab=canaries')
  })

  it('returns null for a value with malformed percent-encoding', () => {
    expect(safeReturnPath('/tickets?q=%E0%A4%A')).toBeNull()
  })

  it('returns null for a non-string value', () => {
    expect(safeReturnPath(42 as unknown as string)).toBeNull()
  })
})

describe('getCallbackUrl, through loginWithProvider', () => {
  beforeEach(() => {
    vi.resetModules()
    signIn.mockReset().mockResolvedValue(undefined)
    vi.stubEnv('AUTH_GITHUB_ID', '<github-client-id>')
    vi.stubEnv('AUTH_GITHUB_SECRET', '<github-client-secret>')
  })

  const redirectFor = async (callbackUrl: string): Promise<string> => {
    currentReferer = `http://localhost:3000/login?callbackUrl=${encodeURIComponent(callbackUrl)}`
    const { loginWithProvider } = await import('@/lib/actions/auth')
    await loginWithProvider('github')
    return (signIn.mock.calls[0][1] as { redirectTo: string }).redirectTo
  }

  it('keeps a dashboard path with its query', async () => {
    expect(await redirectFor('/tickets?pastTarget=1')).toBe('/tickets?pastTarget=1')
  })

  it('keeps the checkout plan', async () => {
    expect(await redirectFor('/checkout?plan=pro')).toBe('/checkout?plan=pro')
  })

  it.each(UNUSUAL.filter((v): v is string => typeof v === 'string' && v !== '').map((v) => [v]))(
    'falls back to the dashboard for %j',
    async (value) => {
      expect(await redirectFor(value)).toBe('/dashboard')
    }
  )

  it('falls back to the dashboard when there is no callbackUrl', async () => {
    currentReferer = 'http://localhost:3000/login'
    const { loginWithProvider } = await import('@/lib/actions/auth')
    await loginWithProvider('github')
    expect(signIn).toHaveBeenCalledWith('github', { redirectTo: '/dashboard' })
  })

  it('still sends a promotion code to checkout', async () => {
    currentReferer = 'http://localhost:3000/login?code=SOMECODE&callbackUrl=%2Ftickets'
    const { loginWithProvider } = await import('@/lib/actions/auth')
    await loginWithProvider('github')
    expect(signIn).toHaveBeenCalledWith('github', { redirectTo: '/checkout?code=SOMECODE' })
  })
})

const UNUSUAL_STRINGS = UNUSUAL.filter((v): v is string => typeof v === 'string')

describe('logoutAndReturnTo', () => {
  beforeEach(() => {
    vi.resetModules()
    signOut.mockReset().mockResolvedValue(undefined)
  })

  const redirectFor = async (callbackUrl: string): Promise<string> => {
    const { logoutAndReturnTo } = await import('@/lib/actions/auth')
    await logoutAndReturnTo(callbackUrl)
    return (signOut.mock.calls[0][0] as { redirectTo: string }).redirectTo
  }

  it('returns to the invite after signing in again', async () => {
    expect(await redirectFor('/invite/some-token')).toBe(`/login?callbackUrl=${encodeURIComponent('/invite/some-token')}`)
  })

  it('keeps the query', async () => {
    expect(await redirectFor('/tickets?pastTarget=1')).toBe(`/login?callbackUrl=${encodeURIComponent('/tickets?pastTarget=1')}`)
  })

  it.each(UNUSUAL_STRINGS.map((v) => [v]))('falls back to the plain login page for %j', async (value) => {
    expect(await redirectFor(value)).toBe('/login')
  })
})

describe('logoutAfterIdle', () => {
  beforeEach(() => {
    vi.resetModules()
    signOut.mockReset().mockResolvedValue(undefined)
  })

  const redirectFor = async (returnTo: string): Promise<URL> => {
    const { logoutAfterIdle } = await import('@/lib/actions/auth')
    await logoutAfterIdle(returnTo)
    return new URL((signOut.mock.calls[0][0] as { redirectTo: string }).redirectTo, 'https://app.example')
  }

  it('returns to the page that was open, with its query', async () => {
    const url = await redirectFor('/tickets?status=open')
    expect(url.pathname).toBe('/login')
    expect(url.searchParams.get('signedOut')).toBe('idle')
    expect(url.searchParams.get('callbackUrl')).toBe('/tickets?status=open')
  })

  it.each(UNUSUAL_STRINGS.map((v) => [v]))('falls back to the login page without a return path for %j', async (value) => {
    const url = await redirectFor(value)
    expect(url.pathname).toBe('/login')
    expect(url.searchParams.get('signedOut')).toBe('idle')
    expect(url.searchParams.has('callbackUrl')).toBe(false)
  })
})
