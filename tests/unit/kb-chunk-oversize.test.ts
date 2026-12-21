import { describe, it, expect, vi } from 'vitest'

vi.mock('@/lib/db/drizzle', () => ({ getDb: vi.fn() }))

import { chunkMarkdown } from '@/lib/ingest/url'
import { estimateTokens, MAX_EMBED_INPUT_CHARS, MAX_EMBED_INPUT_TOKENS } from '@/lib/ingest/embed-batch'

const fits = (c: { question: string; answer: string }) => {
  const text = `${c.question}\n\n${c.answer}`
  return text.length <= MAX_EMBED_INPUT_CHARS && estimateTokens(text) <= MAX_EMBED_INPUT_TOKENS
}

describe('chunk sizes', () => {
  it('keeps every chunk of a 40 KB table within 3,600 characters', () => {
    const row = '| Plan | Price per month | Seats included |\n'
    const chunks = chunkMarkdown(`## Pricing\n${row.repeat(Math.ceil(40_000 / row.length))}`, 'Plans')
    expect(chunks.length).toBeGreaterThan(5)
    for (const chunk of chunks) expect(chunk.answer.length).toBeLessThanOrEqual(3_600)
  })

  it('cuts a 2 MB single line quickly and keeps every chunk embeddable', () => {
    const started = Date.now()
    const chunks = chunkMarkdown(`## Data\n${'x'.repeat(2_000_000)}`, 'Dump')
    expect(Date.now() - started).toBeLessThan(1_000)
    expect(chunks.length).toBeGreaterThan(0)
    for (const chunk of chunks) {
      expect(chunk.answer.length).toBeLessThanOrEqual(3_600)
      expect(fits(chunk)).toBe(true)
    }
  })

  it('splits 2 MB of short lines quickly', () => {
    const started = Date.now()
    const chunks = chunkMarkdown(`## Log\n${'line of text\n'.repeat(160_000)}`, 'Log')
    expect(Date.now() - started).toBeLessThan(1_000)
    for (const chunk of chunks) expect(chunk.answer.length).toBeLessThanOrEqual(3_600)
  })

  it('returns nothing for 2 MB of blank lines', () => {
    const started = Date.now()
    expect(chunkMarkdown(`## Blank\n${'\n'.repeat(2_000_000)}`, 'Blank')).toEqual([])
    expect(Date.now() - started).toBeLessThan(1_000)
  })

  it('keeps chunks of non-Latin text within the embedding token limit', () => {
    const chunks = chunkMarkdown(`## 概要\n${'日本語のテキストです。'.repeat(2_000)}`, '製品')
    expect(chunks.length).toBeGreaterThan(1)
    for (const chunk of chunks) expect(fits(chunk)).toBe(true)
  })

  it('keeps a page with no headings to chunks that fit', () => {
    for (const chunk of chunkMarkdown(`${'plain words here '.repeat(10_000)}`, 'Plain')) expect(fits(chunk)).toBe(true)
  })

  it('leaves ordinary sections as they were', () => {
    const body = 'A normal paragraph of help text that is long enough to keep as a section. '.repeat(3)
    const chunks = chunkMarkdown(`## Reset a password\n${body}\n\n## Billing\n${body}`, 'Help')
    expect(chunks.map((c) => c.heading)).toEqual(['Reset a password', 'Billing'])
  })
})
