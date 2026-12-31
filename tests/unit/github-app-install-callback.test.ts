import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { GET } from '@/app/api/github/callback/route'
import { createOAuthState, oauthNonceCookieName } from '@/lib/oauth/state'

const mock = vi.hoisted(() => ({
  requireOrgAccess: vi.fn(),
  verifyInstallation: vi.fn(),
  listRepos: vi.fn(),
  addRepos: vi.fn(),
}))

vi.mock('@/lib/auth/org', () => ({ requireOrgAccess: mock.requireOrgAccess }))
vi.mock('@/lib/github/user-auth', () => ({ verifyGithubInstallationAccess: mock.verifyInstallation }))
vi.mock('@/lib/github/app', () => ({ listInstallationRepos: mock.listRepos }))
vi.mock('@/lib/db/queries/github', () => ({ addRepos: mock.addRepos }))
vi.mock('@/lib/logger', () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}))

const repos = [
  { owner: 'example', repo: 'docs', isPrivate: false },
  { owner: 'example', repo: 'app', isPrivate: true },
]
const cookieName = oauthNonceCookieName('github')

function callbackRequest(orgId = 7) {
  const { state, nonce } = createOAuthState({ provider: 'github', orgId, userId: 11, from: 'onboarding' })
  const url = new URL('https://app.example.test/api/github/callback')
  url.search = new URLSearchParams({ state, installation_id: '19', code: '<install-code>' }).toString()
  return new NextRequest(url, { headers: { cookie: `${cookieName}=${nonce}` } })
}

describe('GitHub App install callback', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.stubEnv('AUTH_SECRET', '<test-auth-secret>')
    vi.stubEnv('AUTH_URL', 'https://app.example.test')
    mock.requireOrgAccess.mockResolvedValue({ ok: true, orgId: 7, userId: 11 })
    mock.verifyInstallation.mockResolvedValue({ ok: true })
    mock.listRepos.mockResolvedValue(repos)
    mock.addRepos.mockResolvedValue(repos.length)
  })

  afterEach(() => vi.unstubAllEnvs())

  it('connects repositories in the signed workspace before returning to onboarding', async () => {
    const res = await GET(callbackRequest())

    expect(res.status).toBe(307)
    expect(res.headers.get('location')).toBe('https://app.example.test/onboarding?github_connected=1')
    expect(res.cookies.get(cookieName)).toMatchObject({ value: '', maxAge: 0 })
    expect(mock.requireOrgAccess).toHaveBeenCalledWith(['owner', 'admin'])
    expect(mock.verifyInstallation).toHaveBeenCalledWith({
      code: '<install-code>',
      installationId: 19,
      signal: expect.any(AbortSignal),
    })
    expect(mock.listRepos).toHaveBeenCalledWith(19)
    expect(mock.addRepos).toHaveBeenCalledExactlyOnceWith(19, repos, 7)
  })

  it('returns an actionable error when the installation exposes no repositories', async () => {
    mock.listRepos.mockResolvedValue([])
    const res = await GET(callbackRequest())

    expect(res.headers.get('location')).toBe('https://app.example.test/onboarding?github_error=no_repositories')
    expect(res.cookies.get(cookieName)).toMatchObject({ value: '', maxAge: 0 })
    expect(mock.addRepos).not.toHaveBeenCalled()
  })

  it('does not report success when every repository belongs to another workspace', async () => {
    mock.addRepos.mockResolvedValue(0)
    const res = await GET(callbackRequest())

    expect(res.headers.get('location')).toBe('https://app.example.test/onboarding?github_error=repo_already_connected')
    expect(res.cookies.get(cookieName)).toMatchObject({ value: '', maxAge: 0 })
  })

  it('returns an onboarding error instead of throwing if GitHub authorization times out', async () => {
    mock.verifyInstallation.mockRejectedValue(new DOMException('Timed out', 'TimeoutError'))
    const res = await GET(callbackRequest())

    expect(res.headers.get('location')).toBe('https://app.example.test/onboarding?github_error=installation_failed')
    expect(res.cookies.get(cookieName)).toMatchObject({ value: '', maxAge: 0 })
    expect(mock.listRepos).not.toHaveBeenCalled()
  })

  it('refuses a callback for a different workspace before contacting GitHub', async () => {
    const res = await GET(callbackRequest(8))

    expect(res.headers.get('location')).toBe('https://app.example.test/onboarding?github_error=invalid_state')
    expect(mock.verifyInstallation).not.toHaveBeenCalled()
    expect(mock.listRepos).not.toHaveBeenCalled()
    expect(mock.addRepos).not.toHaveBeenCalled()
  })
})
