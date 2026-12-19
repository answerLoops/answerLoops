import { describe, expect, it } from 'vitest'
import { isTrustedImageUrl } from '@/lib/tickets/image-hosts'

describe('isTrustedImageUrl', () => {
  it.each([
    'https://github.com/user-attachments/assets/abc',
    'https://user-images.githubusercontent.com/1/shot.png',
    'https://private-user-images.githubusercontent.com/1/shot.png',
    'https://avatars.githubusercontent.com/u/1',
    'https://raw.githubusercontent.com/org/repo/main/img.png',
    'https://GITHUB.com/user-attachments/assets/abc',
  ])('accepts %s', (url) => {
    expect(isTrustedImageUrl(url)).toBe(true)
  })

  it.each([
    undefined,
    '',
    'not a url',
    'http://github.com/user-attachments/assets/abc',
    'https://github.com.outside.example/a.png',
    'https://githubusercontent.com.outside.example/a.png',
    'https://githubusercontent.com/a.png',
    'https://notgithub.com/a.png',
    'https://outside.example/beacon?d=1',
    'https://user:pass@github.com/a.png',
    'https://github.com:8443/a.png',
    'javascript:alert(1)',
    'data:image/png;base64,AAAA',
  ])('rejects %s', (url) => {
    expect(isTrustedImageUrl(url)).toBe(false)
  })
})
