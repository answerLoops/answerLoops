import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/db/drizzle', () => ({ getDb: vi.fn() }))

import { decodeArticleCursor, encodeArticleCursor } from '@/lib/db/queries/kb-list'

const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64')

describe('article list cursor', () => {
  it('decodes what it encodes', () => {
    const raw = encodeArticleCursor('2026-12-14T10:00:00.123456Z', 42)
    expect(decodeArticleCursor(raw)).toEqual({ sortAt: '2026-12-14T10:00:00.123456Z', id: 42 })
  })

  it('rejects a value that is not a date', () => {
    expect(decodeArticleCursor(b64('x|1'))).toBeNull()
  })

  it('rejects a timestamp Postgres would refuse, so the route answers 400 and not 500', () => {
    for (const bad of [
      '2026-02-30T10:00:00.000000Z', // no 30 February
      '2026-13-01T10:00:00.000000Z',
      '2026-12-14T25:00:00.000000Z',
      '2026-12-14T10:61:00.000000Z',
      '2026-12-14T10:00:61.000000Z',
      '0000-12-14T10:00:00.000000Z',
      '2026-12-14T10:00:00+99:00', // an offset above 15 hours
      '2026-12-14 10:00:00',
    ]) {
      expect(decodeArticleCursor(b64(`${bad}|1`)), bad).toBeNull()
    }
  })

  it('accepts a leap day', () => {
    expect(decodeArticleCursor(b64('2028-02-29T10:00:00.000000Z|1'))).not.toBeNull()
    expect(decodeArticleCursor(b64('2026-02-29T10:00:00.000000Z|1'))).toBeNull()
  })

  it('rejects an id below 1 or beyond the integer range', () => {
    expect(decodeArticleCursor(b64('2026-01-01T00:00:00.000000Z|0'))).toBeNull()
    expect(decodeArticleCursor(b64('2026-01-01T00:00:00.000000Z|99999999999'))).toBeNull()
  })

  it('rejects text that is not base64', () => {
    expect(decodeArticleCursor('not base64 !!')).toBeNull()
    expect(decodeArticleCursor('')).toBeNull()
  })

  it('rejects trailing data and missing parts', () => {
    const good = encodeArticleCursor('2026-01-01T00:00:00.000000Z', 5)
    expect(decodeArticleCursor(`${good}@@`)).toBeNull()
    expect(decodeArticleCursor(b64('2026-01-01T00:00:00.000000Z|5|6'))).toBeNull()
    expect(decodeArticleCursor(b64('2026-01-01T00:00:00.000000Z'))).toBeNull()
    expect(decodeArticleCursor(b64('2026-01-01T00:00:00.000000Z|5x'))).toBeNull()
  })
})
