import { describe, expect, it } from 'vitest'
import { isLikelyRootDomain } from '../../lib/email/domain-hints'

describe('isLikelyRootDomain', () => {
  it.each(['acme.com', 'Acme.COM', ' acme.io ', 'acme.com.', 'acme.co.uk', 'acme.com.au', 'acme.org.uk'])(
    'treats %s as a root domain',
    (input) => expect(isLikelyRootDomain(input)).toBe(true),
  )

  it.each(['help.acme.com', 'support.eu.acme.com', 'help.acme.co.uk', 'mail.acme.com.au'])(
    'treats %s as a subdomain',
    (input) => expect(isLikelyRootDomain(input)).toBe(false),
  )

  it.each(['', '   ', 'acme', 'localhost'])('gives no advice for %j, which is not yet a domain', (input) => {
    expect(isLikelyRootDomain(input)).toBe(false)
  })
})
