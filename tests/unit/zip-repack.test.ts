import { describe, expect, it } from 'vitest'
import { deflateRawSync } from 'zlib'
import { crc32, repackZipWithinLimits, type RepackLimits } from '@/lib/ingest/zip-repack'
import { buildTestZip } from './helpers/zip'

const LIMITS: RepackLimits = { maxEntries: 10, maxUncompressedBytes: 1024 * 1024, maxCompressionRatio: 100 }

/** Text that compresses about as well as real document XML (well under 100:1). */
function documentLike(bytes: number): Buffer {
  let s = ''
  let seed = 1
  while (s.length < bytes) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff
    s += `<w:t>${seed.toString(36)}</w:t>`
  }
  return Buffer.from(s.slice(0, bytes))
}

/** Reads a stored-only archive back with nothing but the format, to check what was written. */
function readStored(archive: Buffer): { name: string; data: Buffer; method: number; crc: number }[] {
  const eocd = archive.length - 22
  expect(archive.readUInt32LE(eocd)).toBe(0x06054b50)
  const count = archive.readUInt16LE(eocd + 10)
  let offset = archive.readUInt32LE(eocd + 16)
  const out = []
  for (let i = 0; i < count; i++) {
    expect(archive.readUInt32LE(offset)).toBe(0x02014b50)
    const method = archive.readUInt16LE(offset + 10)
    const crc = archive.readUInt32LE(offset + 16)
    const size = archive.readUInt32LE(offset + 24)
    const nameLength = archive.readUInt16LE(offset + 28)
    const local = archive.readUInt32LE(offset + 42)
    const name = archive.subarray(offset + 46, offset + 46 + nameLength).toString()
    expect(archive.readUInt32LE(local)).toBe(0x04034b50)
    const start = local + 30 + archive.readUInt16LE(local + 26) + archive.readUInt16LE(local + 28)
    out.push({ name, data: archive.subarray(start, start + size), method, crc })
    offset += 46 + nameLength
  }
  return out
}

describe('crc32', () => {
  it('matches the standard check value', () => {
    expect(crc32(Buffer.from('123456789'))).toBe(0xcbf43926)
    expect(crc32(Buffer.alloc(0))).toBe(0)
  })
})

describe('repackZipWithinLimits', () => {
  it('rewrites deflated and stored entries as stored entries with the same content', () => {
    const doc = documentLike(20_000)
    const zip = buildTestZip([
      { name: 'word/document.xml', data: doc },
      { name: 'docProps/app.xml', data: 'stored text', method: 'store' },
      { name: 'empty/', data: '', method: 'store' },
    ])
    const result = repackZipWithinLimits(zip, LIMITS)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.entries).toBe(3)
    expect(result.uncompressedBytes).toBe(doc.length + 'stored text'.length)
    const entries = readStored(result.archive)
    expect(entries.map((e) => e.name)).toEqual(['word/document.xml', 'docProps/app.xml', 'empty/'])
    expect(entries.every((e) => e.method === 0)).toBe(true)
    expect(entries[0].data.equals(doc)).toBe(true)
    expect(entries[1].data.toString()).toBe('stored text')
    expect(entries.every((e) => e.crc === crc32(e.data))).toBe(true)
  })

  it('gives the same archive when its own output is repacked', () => {
    const zip = buildTestZip([{ name: 'a.xml', data: documentLike(5000) }])
    const first = repackZipWithinLimits(zip, LIMITS)
    if (!first.ok) throw new Error('expected ok')
    const second = repackZipWithinLimits(first.archive, LIMITS)
    if (!second.ok) throw new Error('expected ok')
    expect(second.archive.equals(first.archive)).toBe(true)
  })

  it('accepts an archive with a trailing comment', () => {
    const zip = buildTestZip([{ name: 'a.xml', data: 'hello' }], { comment: 'made by a test' })
    expect(repackZipWithinLimits(zip, LIMITS).ok).toBe(true)
  })

  describe('measures the real unpacked size, not the declared one', () => {
    it('refuses data that unpacks past the limit even when the entry declares a tiny size', () => {
      // 8 MB of zeros packs to a few KB; the entry claims it unpacks to 10 bytes.
      const zip = buildTestZip([{ name: 'word/document.xml', data: Buffer.alloc(8 * 1024 * 1024), declaredSize: 10 }])
      expect(zip.length).toBeLessThan(64 * 1024)
      expect(repackZipWithinLimits(zip, { ...LIMITS, maxCompressionRatio: Infinity })).toEqual({ ok: false, reason: 'too-large' })
    })

    it('refuses data that passes the limit only when entries are added together', () => {
      const half = documentLike(600 * 1024)
      const zip = buildTestZip([
        { name: 'a.xml', data: half },
        { name: 'b.xml', data: half },
      ])
      expect(repackZipWithinLimits(zip, LIMITS)).toEqual({ ok: false, reason: 'too-large' })
    })

    it('refuses an entry whose declared size does not match its data', () => {
      const data = documentLike(1000)
      expect(repackZipWithinLimits(buildTestZip([{ name: 'a', data, declaredSize: 999 }]), LIMITS)).toEqual({ ok: false, reason: 'unreadable' })
      expect(repackZipWithinLimits(buildTestZip([{ name: 'a', data, declaredSize: 1001 }]), LIMITS)).toEqual({ ok: false, reason: 'unreadable' })
    })

    it('accepts exactly the size limit and refuses one byte more', () => {
      const limit = 64 * 1024
      const limits = { ...LIMITS, maxUncompressedBytes: limit }
      for (const method of ['deflate', 'store'] as const) {
        expect(repackZipWithinLimits(buildTestZip([{ name: 'a', data: documentLike(limit), method }]), limits).ok).toBe(true)
        expect(repackZipWithinLimits(buildTestZip([{ name: 'a', data: documentLike(limit + 1), method }]), limits)).toEqual({ ok: false, reason: 'too-large' })
      }
    })

    it('refuses a one-byte entry once the limit is already used up', () => {
      const limits = { ...LIMITS, maxUncompressedBytes: 100 }
      const zip = buildTestZip([
        { name: 'a', data: documentLike(100), method: 'store' },
        { name: 'b', data: 'x' },
      ])
      expect(repackZipWithinLimits(zip, limits)).toEqual({ ok: false, reason: 'too-large' })
    })
  })

  describe('compression ratio', () => {
    it('uses the real ratio over the whole archive, with the limit itself allowed', () => {
      const data = Buffer.alloc(200_000, 'a')
      const packed = deflateRawSync(data).length
      const ratio = data.length / packed
      const zip = buildTestZip([{ name: 'a', data }])
      expect(repackZipWithinLimits(zip, { ...LIMITS, maxCompressionRatio: ratio }).ok).toBe(true)
      expect(repackZipWithinLimits(zip, { ...LIMITS, maxCompressionRatio: ratio - 0.01 })).toEqual({ ok: false, reason: 'too-compressed' })
    })

    it('refuses data packed far tighter than the limit allows', () => {
      const data = Buffer.alloc(500_000)
      expect(data.length / deflateRawSync(data).length).toBeGreaterThan(100)
      expect(repackZipWithinLimits(buildTestZip([{ name: 'a', data }]), LIMITS)).toEqual({ ok: false, reason: 'too-compressed' })
    })
  })

  describe('entry count', () => {
    it('accepts exactly the limit and refuses more', () => {
      const entries = (n: number) => Array.from({ length: n }, (_, i) => ({ name: `f${i}.xml`, data: `entry ${i}` }))
      expect(repackZipWithinLimits(buildTestZip(entries(10)), LIMITS).ok).toBe(true)
      expect(repackZipWithinLimits(buildTestZip(entries(11)), LIMITS)).toEqual({ ok: false, reason: 'too-many-entries' })
    })

    it('refuses an end record whose count disagrees with the directory', () => {
      const entries = [{ name: 'a', data: 'x' }, { name: 'b', data: 'y' }]
      expect(repackZipWithinLimits(buildTestZip(entries, { declaredEntries: 1 }), LIMITS)).toEqual({ ok: false, reason: 'unreadable' })
      expect(repackZipWithinLimits(buildTestZip(entries, { declaredEntries: 3 }), LIMITS)).toEqual({ ok: false, reason: 'unreadable' })
    })
  })

  describe('refuses archives it cannot read safely', () => {
    const unreadable = { ok: false, reason: 'unreadable' }

    it.each([
      ['empty input', Buffer.alloc(0)],
      ['too short', Buffer.alloc(10)],
      ['no end record', Buffer.alloc(200, 1)],
      ['plain text', Buffer.from('this is not a zip archive at all, just text')],
    ])('%s', (_label, buf) => {
      expect(repackZipWithinLimits(buf, LIMITS)).toEqual(unreadable)
    })

    it('an encrypted entry', () => {
      expect(repackZipWithinLimits(buildTestZip([{ name: 'a', data: 'x', flags: 0x0001 }]), LIMITS)).toEqual(unreadable)
    })

    it('a compression method other than stored or deflated', () => {
      expect(repackZipWithinLimits(buildTestZip([{ name: 'a', data: 'x', method: 'store', methodNumber: 12 }]), LIMITS)).toEqual(unreadable)
    })

    it('zip64 markers in the end record or an entry', () => {
      const zip = buildTestZip([{ name: 'a', data: 'x' }])
      const marked = Buffer.from(zip)
      marked.writeUInt16LE(0xffff, marked.length - 12)
      marked.writeUInt16LE(0xffff, marked.length - 14)
      expect(repackZipWithinLimits(marked, LIMITS)).toEqual(unreadable)
      expect(repackZipWithinLimits(buildTestZip([{ name: 'a', data: 'x', declaredSize: 0xffffffff }]), LIMITS)).toEqual(unreadable)
    })

    it('two entries with the same name', () => {
      expect(repackZipWithinLimits(buildTestZip([{ name: 'a', data: 'x' }, { name: 'a', data: 'y' }]), LIMITS)).toEqual(unreadable)
    })

    it('an entry pointing at a local header that is not there', () => {
      expect(repackZipWithinLimits(buildTestZip([{ name: 'a', data: 'x', localOffset: 5 }]), LIMITS)).toEqual(unreadable)
      expect(repackZipWithinLimits(buildTestZip([{ name: 'a', data: 'x', localOffset: 0x7fffffff }]), LIMITS)).toEqual(unreadable)
      expect(repackZipWithinLimits(buildTestZip([{ name: 'a', data: 'x', localSignature: 0x12345678 }]), LIMITS)).toEqual(unreadable)
    })

    it('entry data that runs into the central directory', () => {
      expect(repackZipWithinLimits(buildTestZip([{ name: 'a', data: 'xyz', method: 'store', declaredPackedSize: 500 }]), LIMITS)).toEqual(unreadable)
    })

    it('deflated data that is corrupt', () => {
      const zip = buildTestZip([{ name: 'a', data: 'hello', rawData: Buffer.from([0xff, 0xff, 0xff, 0xff]) }])
      expect(repackZipWithinLimits(zip, LIMITS)).toEqual(unreadable)
    })

    it('a central directory that runs past the end record', () => {
      const zip = buildTestZip([{ name: 'a', data: 'x' }])
      zip.writeUInt32LE(0xfffff, zip.length - 10)
      expect(repackZipWithinLimits(zip, LIMITS)).toEqual(unreadable)
    })
  })
})
