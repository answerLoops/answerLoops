import { describe, it, expect, vi } from 'vitest'
import fs from 'node:fs'
import mammoth from 'mammoth'
import { buildTestZip, minimalDocxEntries } from './helpers/zip'

// pdf-parse loads a worker at import time; nothing here reads PDFs.
vi.mock('pdf-parse', () => ({ PDFParse: class { static setWorker() {} } }))

import { parseFile, FileParseError } from '@/lib/ingest/file-parsers'

/**
 * Runs the real mammoth extractor on the archive parseDocx rebuilds, so a
 * change to how the archive is rewritten cannot pass while breaking imports.
 */
describe('DOCX import with the real extractor', () => {
  it('gives the same text for a document saved by a word processor', async () => {
    const docx = fs.readFileSync('e2e/fixtures/sample.docx')
    const direct = (await mammoth.extractRawText({ buffer: docx })).value
    expect(direct.trim().length).toBeGreaterThan(0)
    expect(await parseFile(docx, 'docx')).toBe(direct)
  })

  it('reads the text of a deflated document', async () => {
    const docx = buildTestZip(minimalDocxEntries(['First paragraph', 'Second paragraph']))
    const text = await parseFile(docx, 'docx')
    expect(text).toContain('First paragraph')
    expect(text).toContain('Second paragraph')
  })

  it('reads a document whose parts are stored without compression', async () => {
    const docx = buildTestZip(minimalDocxEntries(['Stored text']).map((e) => ({ ...e, method: 'store' as const })))
    expect(await parseFile(docx, 'docx')).toContain('Stored text')
  })

  it('reads non-ASCII text and part names', async () => {
    const entries = [...minimalDocxEntries(['Grüße, 日本語']), { name: 'docProps/ünïcode.xml', data: '<x/>' }]
    expect(await parseFile(buildTestZip(entries), 'docx')).toContain('Grüße, 日本語')
  })

  it('refuses a document whose main part unpacks past the limit', async () => {
    const entries = minimalDocxEntries(['x'])
    entries[2] = { name: 'word/document.xml', data: Buffer.alloc(60 * 1024 * 1024), declaredSize: 100 }
    const err = await parseFile(buildTestZip(entries), 'docx').catch((e) => e)
    expect(err).toBeInstanceOf(FileParseError)
    expect(err.message).toMatch(/too large once unpacked/)
  })
})
