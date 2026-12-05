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

  it('throws when the app origin is not configured', () => {
    appOrigin.mockReturnValue(null)
    expect(() => digestLink(7, '/tickets')).toThrow()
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
