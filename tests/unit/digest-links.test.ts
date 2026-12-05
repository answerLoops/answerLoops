import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The workspace links in the daily email (lib/digest/links.ts).

const appOrigin = vi.hoisted(() => vi.fn((): string | null => 'https://app.example'))
vi.mock('@/lib/site', () => ({ appOrigin }))

import { DIGEST_LINK_PATHS, digestLink, isDigestLinkPath } from '@/lib/digest/links'

beforeEach(() => {
  appOrigin.mockReset().mockReturnValue('https://app.example')
})

afterEach(() => {
  vi.clearAllMocks()
})

describe('digestLink', () => {
  it('opens the path through the workspace link, encoded', () => {
    expect(digestLink(7, '/tickets?pastTarget=1')).toBe('https://app.example/go/7?to=%2Ftickets%3FpastTarget%3D1')
  })

  it('builds a link for every listed path', () => {
    for (const p of DIGEST_LINK_PATHS) {
      expect(digestLink(3, p)).toBe(`https://app.example/go/3?to=${encodeURIComponent(p)}`)
    }
  })

  it('throws for a path outside the list', () => {
    expect(() => digestLink(7, '/settings')).toThrow()
    expect(() => digestLink(7, '/api/team/members')).toThrow()
  })

  it('throws for an org id that is not a positive integer', () => {
    expect(() => digestLink(0, '/tickets')).toThrow()
    expect(() => digestLink(-1, '/tickets')).toThrow()
    expect(() => digestLink(1.5, '/tickets')).toThrow()
    expect(() => digestLink(Number.NaN, '/tickets')).toThrow()
  })

  it('falls back to AUTH_URL when the app origin is not set, as the other system emails do', () => {
    appOrigin.mockReturnValue(null)
    vi.stubEnv('AUTH_URL', 'https://self-hosted.example/some/path')
    vi.stubEnv('NEXTAUTH_URL', '')
    expect(digestLink(7, '/tickets')).toBe('https://self-hosted.example/go/7?to=%2Ftickets')
    vi.unstubAllEnvs()
  })

  it('falls back to NEXTAUTH_URL when AUTH_URL is not set', () => {
    appOrigin.mockReturnValue(null)
    vi.stubEnv('AUTH_URL', undefined)
    vi.stubEnv('NEXTAUTH_URL', 'https://older.example')
    expect(digestLink(7, '/leads')).toBe('https://older.example/go/7?to=%2Fleads')
    vi.unstubAllEnvs()
  })

  it('prefers the app origin over AUTH_URL', () => {
    vi.stubEnv('AUTH_URL', 'https://self-hosted.example')
    expect(digestLink(7, '/tickets')).toBe('https://app.example/go/7?to=%2Ftickets')
    vi.unstubAllEnvs()
  })

  it('throws when no public URL is configured, or the value is not a URL', () => {
    appOrigin.mockReturnValue(null)
    vi.stubEnv('AUTH_URL', undefined)
    vi.stubEnv('NEXTAUTH_URL', undefined)
    expect(() => digestLink(7, '/tickets')).toThrow()
    vi.stubEnv('AUTH_URL', 'not a url')
    expect(() => digestLink(7, '/tickets')).toThrow()
    vi.unstubAllEnvs()
  })
})

describe('isDigestLinkPath', () => {
  it.each(['/tickets', '/tickets?pastTarget=1', '/kb?tab=canaries', '/integrations?tab=email', '/leads', '/ai-chat', '/dashboard', '/tickets/42'])(
    'accepts %s',
    (p) => {
      expect(isDigestLinkPath(p)).toBe(true)
    }
  )

  it.each(['/api/team/members', '/ticketsx', '/settings', '/', '//example.com', 'https://example.com', '/%2F%2Fexample.com', '/tickets/../settings', 'tickets'])(
    'refuses %s',
    (p) => {
      expect(isDigestLinkPath(p)).toBe(false)
    }
  )
})
