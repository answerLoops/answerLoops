import { embedTexts } from '@/lib/ai/embed'

export const MAX_EMBED_INPUT_TOKENS = 7_500
export const MAX_EMBED_INPUT_CHARS = 6_000
export const MAX_EMBED_REQUEST_TOKENS = 200_000
export const MAX_EMBED_REQUEST_INPUTS = 512

/** Thrown when one text is too large to embed as a single input. */
export class EmbedInputTooLargeError extends Error {
  constructor() {
    super('A section is too large to embed')
    this.name = 'EmbedInputTooLargeError'
  }
}

/** Thrown when the workspace's embedding model changed between embedding a page and saving it. */
export class EmbeddingModelChangedError extends Error {
  constructor() {
    super('The embedding model changed while the page was being imported')
    this.name = 'EmbeddingModelChangedError'
  }
}

/** A cheap upper-bound token estimate: one token per three plain characters, two per other character. */
export function estimateTokens(text: string): number {
  let ascii = 0
  let other = 0
  for (const char of text) {
    if (char.charCodeAt(0) < 128) ascii++
    else other++
  }
  return Math.ceil(ascii / 3) + 2 * other
}

/**
 * Embed many texts with as few provider calls as the limits allow. Consecutive
 * texts share a call until it would hold 512 inputs or about 200,000 tokens, so
 * a whole group of pages is embedded together instead of one call per section.
 * The vectors come back in the order the texts were given.
 */
export async function embedInBatches(texts: string[], orgId: number): Promise<{ embeddings: number[][]; model: string }> {
  const sizes = texts.map((text) => {
    const tokens = estimateTokens(text)
    if (text.length > MAX_EMBED_INPUT_CHARS || tokens > MAX_EMBED_INPUT_TOKENS) throw new EmbedInputTooLargeError()
    return tokens
  })

  const groups: string[][] = []
  let current: string[] = []
  let currentTokens = 0
  texts.forEach((text, i) => {
    if (current.length > 0 && (current.length >= MAX_EMBED_REQUEST_INPUTS || currentTokens + sizes[i] > MAX_EMBED_REQUEST_TOKENS)) {
      groups.push(current)
      current = []
      currentTokens = 0
    }
    current.push(text)
    currentTokens += sizes[i]
  })
  if (current.length > 0) groups.push(current)

  const embeddings: number[][] = []
  let model = ''
  for (const group of groups) {
    const result = await embedTexts(group, orgId, { maxRetries: 4, maxParallelCalls: 2 })
    embeddings.push(...result.embeddings)
    model = result.model
  }
  return { embeddings, model }
}
