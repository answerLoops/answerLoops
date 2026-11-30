import { describe, expect, it } from 'vitest'
import { isSafeExternalUrl } from '@/lib/url/safe-external'

describe('isSafeExternalUrl', () => {
  it.each(['https://example.com', 'http://example.com/a?b=c#d', 'HTTPS://EXAMPLE.COM/x'])('accepts %s', (url) => {
    expect(isSafeExternalUrl(url)).toBe(true)
  })

  it.each([
    'javascript:alert(1)',
    ' javascript:alert(1)',
    'JaVaScRiPt:alert(1)',
    'java\tscript:alert(1)',
    'data:text/html,hi',
    'vbscript:x',
    'file:///etc/hosts',
    'mailto:a@b.c',
    '/relative/path',
    '//example.com/protocol-relative',
    'not a url',
    '',
  ])('rejects %j', (url) => {
    expect(isSafeExternalUrl(url)).toBe(false)
  })

  it('rejects null and undefined', () => {
    expect(isSafeExternalUrl(null)).toBe(false)
    expect(isSafeExternalUrl(undefined)).toBe(false)
  })
})
