import { describe, expect, it } from 'vitest'
import { parseSender } from '@/lib/email/parse-sender'

// The behaviour email ingest had before this helper existed, kept here only as
// the reference the new implementation must match.
function reference(from: string): { name: string; email: string } {
  const match = from.match(/^(.+?)\s*<([^>]+)>$/)
  if (match) return { name: match[1].trim(), email: match[2].trim().toLowerCase() }
  return { name: from.trim(), email: from.trim().toLowerCase() }
}

describe('parseSender', () => {
  it('splits a display name from the address', () => {
    expect(parseSender('Jane Smith <Jane@Example.com>')).toEqual({ name: 'Jane Smith', email: 'jane@example.com' })
    expect(parseSender('"Smith, Jane" <jane@example.com>')).toEqual({ name: 'Smith, Jane', email: 'jane@example.com' })
  })

  it('uses a bare address as both name and address', () => {
    expect(parseSender('  Jane@Example.com ')).toEqual({ name: 'Jane@Example.com', email: 'jane@example.com' })
  })

  it('reads the address from a value that is only <address>', () => {
    expect(parseSender('<Jane@Example.com>')).toEqual({ name: 'Jane@Example.com', email: 'jane@example.com' })
    expect(parseSender('  < jane@example.com >  ')).toEqual({ name: 'jane@example.com', email: 'jane@example.com' })
  })

  it('falls back to the address as the name when the quoted name is empty', () => {
    expect(parseSender('"" <jane@example.com>')).toEqual({ name: 'jane@example.com', email: 'jane@example.com' })
  })

  it('takes the first "<" that can start the address', () => {
    expect(parseSender('a <b <c>')).toEqual(reference('a <b <c>'))
    expect(parseSender('a <b <c>').name).toBe('a')
  })

  it('does not let the name run across a line break', () => {
    expect(parseSender('Jane\nSmith <jane@example.com>')).toEqual(reference('Jane\nSmith <jane@example.com>'))
    expect(parseSender('Jane\n<jane@example.com>')).toEqual({ name: 'Jane', email: 'jane@example.com' })
  })

  it('matches the previous behaviour on generated input', () => {
    // Small alphabet built from the pieces the rule looks for: angle brackets,
    // whitespace and the line breaks "." does not match.
    const parts = ['<', '>', ' ', '\t', '\n', '\r', '\u2028', 'a', 'B', '@', '<x>', ' <']
    let seed = 777
    const rand = (n: number) => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff
      return seed % n
    }
    for (let i = 0; i < 20_000; i++) {
      const len = rand(10)
      let s = ''
      for (let j = 0; j < len; j++) s += parts[rand(parts.length)]
      expect(parseSender(s), JSON.stringify(s)).toEqual(reference(s))
    }
  })

  it('handles a 2 MB value built to be slow to split', () => {
    const lt = 'a' + '<'.repeat(2_000_000)
    expect(parseSender(lt)).toEqual({ name: lt, email: lt.toLowerCase() })
    const spaced = 'a' + ' <'.repeat(1_000_000)
    expect(parseSender(spaced).name).toBe(spaced.trim())
    const closed = 'a' + ' '.repeat(2_000_000) + '<b>'
    expect(parseSender(closed)).toEqual({ name: 'a', email: 'b' })
  })
})
