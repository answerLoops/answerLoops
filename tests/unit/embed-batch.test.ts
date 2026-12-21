import { describe, it, expect, vi, beforeEach } from 'vitest'

const h = vi.hoisted(() => ({ embedTexts: vi.fn() }))
vi.mock('@/lib/ai/embed', () => ({ embedTexts: h.embedTexts }))

import { embedInBatches, estimateTokens, EmbedInputTooLargeError } from '@/lib/ingest/embed-batch'

beforeEach(() => {
  h.embedTexts.mockReset()
  h.embedTexts.mockImplementation(async (texts: string[]) => ({
    embeddings: texts.map((t) => [t.length]),
    tokens: 0,
    model: 'm',
  }))
})

describe('estimating embedding size', () => {
  it('counts plain characters in threes and other characters as two tokens each', () => {
    expect(estimateTokens('abc')).toBe(1)
    expect(estimateTokens('日本')).toBe(4)
  })
})

describe('embedding in batches', () => {
  it('splits many short texts into calls of at most 512 inputs', async () => {
    const texts = Array.from({ length: 1_300 }, (_, i) => `text ${i}`)
    const result = await embedInBatches(texts, 7)
    expect(h.embedTexts.mock.calls.map((c) => c[0].length)).toEqual([512, 512, 276])
    expect(result.embeddings).toHaveLength(1_300)
    expect(result.model).toBe('m')
    expect(h.embedTexts.mock.calls[0][1]).toBe(7)
    expect(h.embedTexts.mock.calls[0][2]).toEqual({ maxRetries: 4, maxParallelCalls: 2 })
  })

  it('keeps a call under about 200,000 tokens', async () => {
    const big = 'a'.repeat(5_000)
    await embedInBatches(Array.from({ length: 60 }, () => big), 1)
    expect(h.embedTexts).toHaveBeenCalledTimes(1)
    h.embedTexts.mockClear()
    await embedInBatches(Array.from({ length: 130 }, () => big), 1)
    expect(h.embedTexts.mock.calls.map((c) => c[0].length)).toEqual([119, 11])
  })

  it('returns the vectors in the order the texts were given', async () => {
    const texts = Array.from({ length: 600 }, (_, i) => 'x'.repeat(i + 1))
    const { embeddings } = await embedInBatches(texts, 1)
    expect(embeddings.map((e) => e[0])).toEqual(texts.map((t) => t.length))
  })

  it('refuses a text too large to embed as one input, before any call', async () => {
    await expect(embedInBatches(['fine', 'a'.repeat(6_001)], 1)).rejects.toBeInstanceOf(EmbedInputTooLargeError)
    expect(h.embedTexts).not.toHaveBeenCalled()
  })

  it('does nothing for no texts', async () => {
    expect(await embedInBatches([], 1)).toEqual({ embeddings: [], model: '' })
    expect(h.embedTexts).not.toHaveBeenCalled()
  })
})
