import { describe, expect, it } from 'vitest'
import { escapeLike } from '@/lib/db/like'

describe('escapeLike', () => {
  it('escapes the percent wildcard', () => {
    expect(escapeLike('100%')).toBe('100\\%')
  })

  it('escapes the underscore wildcard', () => {
    expect(escapeLike('a_b')).toBe('a\\_b')
  })

  it('doubles a backslash', () => {
    expect(escapeLike('a\\b')).toBe('a\\\\b')
  })

  it('leaves plain text unchanged', () => {
    expect(escapeLike('plain text 123')).toBe('plain text 123')
  })
})
