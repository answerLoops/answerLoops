import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const h = vi.hoisted(() => ({
  extractRawText: vi.fn(),
  getInfo: vi.fn(),
  getText: vi.fn(),
  destroy: vi.fn(),
}))

vi.mock('mammoth', () => ({ default: { extractRawText: h.extractRawText } }))
vi.mock('pdf-parse', () => ({
  PDFParse: class {
    static setWorker() {}
    getInfo = h.getInfo
    getText = h.getText
    destroy = h.destroy
  },
}))

import {
  parseFile,
  normalizeFileName,
  FileParseError,
  MAX_PDF_PAGES,
  PDF_PARSE_TIMEOUT_MS,
  DOCX_PARSE_TIMEOUT_MS,
  MAX_DOCX_UNCOMPRESSED_BYTES,
} from '@/lib/ingest/file-parsers'
import { buildTestZip, type TestZipEntry } from './helpers/zip'

// The upload route refuses files over 10 MB.
const MAX_UPLOAD_SIZE_FOR_TEST = 10 * 1024 * 1024

const manyEntries = (n: number): TestZipEntry[] =>
  Array.from({ length: n }, (_, i) => ({ name: `f${i}.xml`, data: `<x>${i}</x>` }))

/** Text that compresses about as well as real document XML (well under 100:1). */
function documentLike(bytes: number): Buffer {
  let s = ''
  let seed = 7
  while (s.length < bytes) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff
    s += `<w:t>${seed.toString(36)}</w:t>`
  }
  return Buffer.from(s.slice(0, bytes))
}

describe('parseFile docx limits', () => {
  beforeEach(() => {
    h.extractRawText.mockReset()
    h.extractRawText.mockResolvedValue({ value: 'document text' })
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('extracts a normal archive from the rebuilt copy, not the upload', async () => {
    const upload = buildTestZip(manyEntries(12))
    await expect(parseFile(upload, 'docx')).resolves.toBe('document text')
    expect(h.extractRawText).toHaveBeenCalledTimes(1)
    const handed = h.extractRawText.mock.calls[0][0].buffer as Buffer
    expect(Buffer.isBuffer(handed)).toBe(true)
    expect(handed.equals(upload)).toBe(false)
    // Every entry in the rebuilt copy is stored, with no compression.
    expect(handed.readUInt16LE(8)).toBe(0)
  })

  it('accepts exactly 2000 entries', async () => {
    await expect(parseFile(buildTestZip(manyEntries(2000)), 'docx')).resolves.toBe('document text')
  })

  it('rejects more than 2000 entries before extraction', async () => {
    const err = await parseFile(buildTestZip(manyEntries(2001)), 'docx').catch((e) => e)
    expect(err).toBeInstanceOf(FileParseError)
    expect(err.message).toMatch(/too many internal parts/)
    expect(h.extractRawText).not.toHaveBeenCalled()
  })

  it('rejects data that unpacks past 50 MB even when the entry declares a small size', async () => {
    // About 60 KB uploaded; the entry claims 1 KB; the data unpacks to 60 MB.
    const zip = buildTestZip([{ name: 'word/document.xml', data: Buffer.alloc(60 * 1024 * 1024), declaredSize: 1024 }])
    expect(zip.length).toBeLessThan(MAX_UPLOAD_SIZE_FOR_TEST)
    const err = await parseFile(zip, 'docx').catch((e) => e)
    expect(err).toBeInstanceOf(FileParseError)
    expect(err.message).toMatch(/too large once unpacked/)
    expect(h.extractRawText).not.toHaveBeenCalled()
  })

  it('accepts exactly 50 MB unpacked and rejects one byte more', async () => {
    const limit = MAX_DOCX_UNCOMPRESSED_BYTES
    const atLimit = buildTestZip([{ name: 'word/document.xml', data: Buffer.alloc(limit), method: 'store' }])
    await expect(parseFile(atLimit, 'docx')).resolves.toBe('document text')
    const over = buildTestZip([
      { name: 'word/document.xml', data: Buffer.alloc(limit), method: 'store' },
      { name: 'extra.xml', data: 'x', method: 'store' },
    ])
    const err = await parseFile(over, 'docx').catch((e) => e)
    expect(err.message).toMatch(/too large once unpacked/)
    expect(h.extractRawText).toHaveBeenCalledTimes(1)
  })

  it('rejects data compressed beyond 100:1 before extraction', async () => {
    const zip = buildTestZip([{ name: 'word/document.xml', data: Buffer.alloc(2 * 1024 * 1024) }])
    const err = await parseFile(zip, 'docx').catch((e) => e)
    expect(err).toBeInstanceOf(FileParseError)
    expect(err.message).toMatch(/compressed in a way/)
    expect(h.extractRawText).not.toHaveBeenCalled()
  })

  it('accepts ordinary document text', async () => {
    const zip = buildTestZip([{ name: 'word/document.xml', data: documentLike(1024 * 1024) }])
    await expect(parseFile(zip, 'docx')).resolves.toBe('document text')
  })

  it('rejects data that is not a zip archive without calling the extractor', async () => {
    const err = await parseFile(Buffer.from('plainly not a docx'.repeat(5)), 'docx').catch((e) => e)
    expect(err).toBeInstanceOf(FileParseError)
    expect(err.message).toMatch(/could not be read/)
    expect(h.extractRawText).not.toHaveBeenCalled()
  })

  it('rejects an entry whose declared size does not match its data', async () => {
    const zip = buildTestZip([{ name: 'word/document.xml', data: documentLike(5000), declaredSize: 4000 }])
    const err = await parseFile(zip, 'docx').catch((e) => e)
    expect(err.message).toMatch(/could not be read/)
    expect(h.extractRawText).not.toHaveBeenCalled()
  })

  it('treats archives that need the 64-bit directory as unreadable', async () => {
    const zip = buildTestZip(manyEntries(1))
    zip.writeUInt16LE(0xffff, zip.length - 12)
    zip.writeUInt16LE(0xffff, zip.length - 14)
    await expect(parseFile(zip, 'docx')).rejects.toBeInstanceOf(FileParseError)
    expect(h.extractRawText).not.toHaveBeenCalled()
  })

  it('gives up on extraction that runs past the timeout', async () => {
    vi.useFakeTimers()
    h.extractRawText.mockReturnValue(new Promise(() => {})) // never settles
    const pending = parseFile(buildTestZip(manyEntries(3)), 'docx').catch((e) => e)
    await vi.advanceTimersByTimeAsync(DOCX_PARSE_TIMEOUT_MS - 1)
    expect(await Promise.race([pending, Promise.resolve('still waiting')])).toBe('still waiting')
    await vi.advanceTimersByTimeAsync(1)
    const err = await pending
    expect(err).toBeInstanceOf(FileParseError)
    expect(err.message).toMatch(/took too long/)
  })

  it('does not time out a document that finishes in time and leaves no timer behind', async () => {
    vi.useFakeTimers()
    await expect(parseFile(buildTestZip(manyEntries(3)), 'docx')).resolves.toBe('document text')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('passes an extraction failure through instead of reporting a timeout', async () => {
    vi.useFakeTimers()
    h.extractRawText.mockRejectedValue(new Error('corrupt xml'))
    const err = await parseFile(buildTestZip(manyEntries(3)), 'docx').catch((e) => e)
    expect(err).not.toBeInstanceOf(FileParseError)
    expect(err.message).toBe('corrupt xml')
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('parseFile pdf limits', () => {
  beforeEach(() => {
    h.getInfo.mockReset()
    h.getText.mockReset()
    h.destroy.mockReset()
    h.destroy.mockResolvedValue(undefined)
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('extracts a PDF within the page cap', async () => {
    h.getInfo.mockResolvedValue({ total: MAX_PDF_PAGES })
    h.getText.mockResolvedValue({ text: 'pdf text' })
    await expect(parseFile(Buffer.from('%PDF'), 'pdf')).resolves.toBe('pdf text')
    expect(h.destroy).toHaveBeenCalled()
  })

  it('rejects a PDF over the page cap without extracting text', async () => {
    h.getInfo.mockResolvedValue({ total: MAX_PDF_PAGES + 1 })
    const err = await parseFile(Buffer.from('%PDF'), 'pdf').catch((e) => e)
    expect(err).toBeInstanceOf(FileParseError)
    expect(err.message).toContain(`${MAX_PDF_PAGES} pages`)
    expect(h.getText).not.toHaveBeenCalled()
    expect(h.destroy).toHaveBeenCalled()
  })

  it('gives up after the timeout and still releases the parser', async () => {
    vi.useFakeTimers()
    h.getInfo.mockResolvedValue({ total: 3 })
    h.getText.mockReturnValue(new Promise(() => {})) // never settles
    const pending = parseFile(Buffer.from('%PDF'), 'pdf').catch((e) => e)
    await vi.advanceTimersByTimeAsync(PDF_PARSE_TIMEOUT_MS + 1)
    const err = await pending
    expect(err).toBeInstanceOf(FileParseError)
    expect(err.message).toMatch(/took too long/)
    expect(h.destroy).toHaveBeenCalled()
  })

  it('does not time out a PDF that finishes in time', async () => {
    vi.useFakeTimers()
    h.getInfo.mockResolvedValue({ total: 3 })
    h.getText.mockResolvedValue({ text: 'ok' })
    await expect(parseFile(Buffer.from('%PDF'), 'pdf')).resolves.toBe('ok')
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('normalizeFileName', () => {
  it('keeps only the last path segment', () => {
    expect(normalizeFileName('../../etc/passwd.txt')).toBe('passwd.txt')
    expect(normalizeFileName('C:\\Users\\me\\notes.md')).toBe('notes.md')
    expect(normalizeFileName('a/b/c.pdf')).toBe('c.pdf')
  })

  it('strips control characters', () => {
    expect(normalizeFileName('no\u0000tes\n\r\t.txt')).toBe('notes.txt')
    expect(normalizeFileName('a\u007fb\u0085c.md')).toBe('abc.md')
  })

  it('limits the length to 200 characters and keeps the extension', () => {
    const out = normalizeFileName(`${'a'.repeat(500)}.pdf`)
    expect(out.length).toBe(200)
    expect(out.endsWith('.pdf')).toBe(true)
  })

  it('leaves ordinary names alone and returns empty for nothing usable', () => {
    expect(normalizeFileName('Quarterly report (final).docx')).toBe('Quarterly report (final).docx')
    expect(normalizeFileName('')).toBe('')
    expect(normalizeFileName('dir/')).toBe('')
    expect(normalizeFileName('\u0001\u0002')).toBe('')
  })
})
