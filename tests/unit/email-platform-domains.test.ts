import { afterEach, describe, expect, it, vi } from 'vitest'
import { isReservedPlatformDomain, platformEmailDomains } from '@/lib/email/platform-domains'

// On the hosted service the platform's own mail domains are shared by every
// workspace, so none of them (or their subdomains) can become one workspace's
// custom domain. A self-hosted operator owns their sending domain outright.

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('reserved platform email domains', () => {
  it('reserves the hosted domains, their subdomains and the configured sender domain on cloud', () => {
    vi.stubEnv('DEPLOYMENT_MODE', 'cloud')
    vi.stubEnv('RESEND_FROM', 'answerLoops <notify@mail.platform.example>')
    expect(platformEmailDomains()).toEqual(expect.arrayContaining(['answerloops.com', 'answerloops.app', 'mail.platform.example']))
    for (const d of ['answerloops.com', 'inbox.answerloops.app', 'ANSWERLOOPS.COM.', 'mail.platform.example', 'x.mail.platform.example']) {
      expect(isReservedPlatformDomain(d)).toBe(true)
    }
    for (const d of ['acme.com', 'notanswerloops.com', 'answerloops.com.acme.io', 'platform.example']) {
      expect(isReservedPlatformDomain(d)).toBe(false)
    }
  })

  it('reads a bare sender address too', () => {
    vi.stubEnv('DEPLOYMENT_MODE', 'cloud')
    vi.stubEnv('RESEND_FROM', 'support@send.example.org')
    expect(isReservedPlatformDomain('send.example.org')).toBe(true)
  })

  it('reserves nothing on a self-hosted install', () => {
    vi.stubEnv('DEPLOYMENT_MODE', 'self-hosted')
    vi.stubEnv('RESEND_FROM', 'support@acme.com')
    expect(isReservedPlatformDomain('acme.com')).toBe(false)
    expect(isReservedPlatformDomain('answerloops.com')).toBe(false)
  })
})
