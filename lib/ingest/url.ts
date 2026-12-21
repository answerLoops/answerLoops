import FirecrawlApp from '@mendable/firecrawl-js'
import { assertEmbeddingAvailable } from '@/lib/ai/embed'
import { countArticles } from '@/lib/db/queries/kb'
import { findExactDuplicates } from '@/lib/db/queries/kb-duplicates'
import { getDb } from '@/lib/db/drizzle'
import { assertEmbeddingModelPinned, createArticlesFromSourceWithinCap } from '@/lib/db/queries/kb-article-cap'
import { forgetArticleReviewStateCounts } from '@/lib/db/queries/kb-list-counts-cache'
import { reservePages } from '@/lib/db/queries/kb-scrape-usage'
import { embedInBatches, EmbeddingModelChangedError, estimateTokens, MAX_EMBED_INPUT_CHARS, MAX_EMBED_INPUT_TOKENS } from '@/lib/ingest/embed-batch'
import { siteLimitsForOrg } from '@/lib/kb/site-limits'
import { getKBSourceByFilename, insertUrlSource, setSourceChunkCount } from '@/lib/db/queries/kb-sources'
import { articleCapForOrg } from '@/lib/kb/limits'
import { contentHash } from '@/lib/kb/revision'
import { assertImportableUrl, type ValidatedImportUrl } from '@/lib/ingest/url-validation'
import { MOCK_EXTERNALS } from '@/lib/mock-mode'
import { logScrapeError, ScrapeEmptyError } from '@/lib/ingest/scrape-errors'

const MAX_CHUNK_CHARS = 1800
const MIN_CHUNK_CHARS = 60

// Each saved chunk costs an embedding call, so the work for one page is bounded.
const MAX_CHUNKS_PER_PAGE = 150       // bounds embeddings for one page
const MAX_CHARS_PER_PAGE = 600_000    // bounds total text embedded for one page
const MAX_QUESTION_CHARS = 300        // heading / title length per article

export class IngestLimitError extends Error {}

function clampQuestion(text: string): string {
  const t = text.trim()
  return t.length > MAX_QUESTION_CHARS ? t.slice(0, MAX_QUESTION_CHARS).trimEnd() : t
}

interface Chunk {
  question: string
  answer: string
  /**
   * The bare section heading the title was built from (the page title when the
   * section has none). Duplicate checks compare it, so the same section under
   * another page or file title is still recognised as a copy.
   */
  heading?: string
}

// An article's title is what gets embedded alongside its text (and what the
// re-embed job and manual edits embed again later), so it carries the page the
// section came from. A section headed "Pro" on a pricing page is stored as
// "Pricing › Pro": a visitor asking "what does it cost?" never says "Pro", but
// the page title puts the section near that question. The heading alone is
// used when there is no page title or it would only repeat the heading.
export function sectionTitle(pageTitle: string, heading: string): string {
  const page = pageTitle.trim()
  const head = heading.trim()
  if (!head) return clampQuestion(page)
  if (!page || page.toLowerCase() === head.toLowerCase()) return clampQuestion(head)
  return clampQuestion(`${page} › ${head}`)
}

// A single piece of text (a paragraph, a table, a line) longer than this is
// split again, so one block of text cannot make a chunk too large to embed.
const MAX_PIECE_CHARS = 2 * MAX_CHUNK_CHARS

function fitsEmbedInput(question: string, answer: string): boolean {
  const text = `${question}\n\n${answer}`
  return text.length <= MAX_EMBED_INPUT_CHARS && estimateTokens(text) <= MAX_EMBED_INPUT_TOKENS
}

// Cut text into pieces of at most `size` characters, each a run of whole lines
// where a line fits and a hard cut where one does not.
function splitLines(text: string, size: number): string[] {
  const pieces: string[] = []
  let current = ''
  const flush = () => {
    if (current.trim() !== '') pieces.push(current.trim())
    current = ''
  }
  for (const line of text.split('\n')) {
    if (line.length > size) {
      flush()
      for (let at = 0; at < line.length; at += size) {
        const cut = line.slice(at, at + size).trim()
        if (cut !== '') pieces.push(cut)
      }
      continue
    }
    if (current.length + line.length + 1 > size) flush()
    current = current ? `${current}\n${line}` : line
  }
  flush()
  return pieces
}

// Split a paragraph that is too long on single line breaks, then on a hard cut.
function splitLongPiece(piece: string): string[] {
  return piece.length > MAX_PIECE_CHARS ? splitLines(piece, MAX_CHUNK_CHARS) : [piece]
}

// Keep halving a chunk's answer until the text embedded with its title fits the
// embedding input limits, so text that costs many tokens per character (such as
// non-Latin scripts) is never sent as one oversized input.
function fitForEmbedding(question: string, heading: string, answer: string): Chunk[] {
  if (fitsEmbedInput(question, answer)) return [{ question, heading, answer }]
  if (answer.length < 2) return []
  const middle = Math.floor(answer.length / 2)
  const lineBreak = answer.lastIndexOf('\n', middle)
  const at = lineBreak > middle / 2 ? lineBreak : middle
  return [...fitForEmbedding(question, heading, answer.slice(0, at).trim()), ...fitForEmbedding(question, heading, answer.slice(at).trim())].filter(
    (c) => c.answer !== '',
  )
}

export function chunkMarkdown(markdown: string, pageTitle: string): Chunk[] {
  // Split on h2/h3 headings; each section = one KB article
  const sections = markdown.split(/\n(?=#{2,3} )/)
  const chunks: Chunk[] = []
  const fallbackTitle = clampQuestion(pageTitle)
  const push = (question: string, heading: string, answer: string) => {
    for (const piece of fitForEmbedding(question, heading, answer)) chunks.push(piece)
  }

  for (const section of sections) {
    const lines = section.trim().split('\n')
    const rawHeading = lines[0].replace(/^#+\s*/, '')
    const question = sectionTitle(pageTitle, rawHeading)
    const heading = clampQuestion(rawHeading) || fallbackTitle
    const body = lines.slice(1).join('\n').trim()

    if (body.length < MIN_CHUNK_CHARS) continue

    // If a section is very long, split on double-newline paragraphs
    if (body.length > MAX_CHUNK_CHARS) {
      const paras = body.split(/\n{2,}/).flatMap(splitLongPiece)
      let current = ''
      for (const para of paras) {
        if ((current + para).length > MAX_CHUNK_CHARS && current) {
          push(question, heading, current.trim())
          current = para
        } else {
          current = current ? `${current}\n\n${para}` : para
        }
      }
      if (current.trim().length >= MIN_CHUNK_CHARS) {
        push(question, heading, current.trim())
      }
    } else {
      push(question, heading, body)
    }
  }

  // Fallback: no headings → the start of the page as one chunk
  if (chunks.length === 0 && markdown.trim().length >= MIN_CHUNK_CHARS) {
    push(fallbackTitle, fallbackTitle, markdown.trim().slice(0, MAX_CHUNK_CHARS))
  }

  return chunks
}

function makeClient() {
  const apiKey = process.env.FIRECRAWL_API_KEY
  if (!apiKey) throw new Error('FIRECRAWL_API_KEY is not set')
  const apiUrl = process.env.FIRECRAWL_API_URL // optional: point to self-hosted instance
  return new FirecrawlApp({ apiKey, ...(apiUrl ? { apiUrl } : {}) })
}

// Trim a page's chunk list to the per-page allowance (count and total chars).
function applyPageCaps(chunks: Chunk[]): Chunk[] {
  let chunksLeft = MAX_CHUNKS_PER_PAGE
  let charsLeft = MAX_CHARS_PER_PAGE
  const capped: Chunk[] = []
  for (const chunk of chunks) {
    if (chunksLeft <= 0) break
    const len = chunk.question.length + chunk.answer.length
    if (len > charsLeft) break
    charsLeft -= len
    chunksLeft -= 1
    capped.push(chunk)
  }
  return capped
}

const kbFullMessage = (cap: number) =>
  `Knowledge base is full (${cap.toLocaleString('en-US')} articles). Delete some before importing more.`

/**
 * Save one page whole or not at all. The sections are embedded first, in as
 * few provider calls as the limits allow, and nothing is written until they all
 * have vectors. Then one transaction creates the source and every article, so
 * a failure at any point leaves no source behind, and a second import of the
 * same address at the same moment finds the source already there and writes
 * nothing. If the workspace's embedding model changes in between, the page is
 * embedded again once with the new model.
 */
async function importPageAtomically(opts: {
  orgId: number
  filename: string
  sizeBytes: number
  chunks: Chunk[]
}): Promise<{ created: number; duplicates: number; skipped?: boolean }> {
  try {
    return await importPageOnce(opts)
  } catch (err) {
    if (err instanceof EmbeddingModelChangedError) return importPageOnce(opts)
    throw err
  }
}

async function importPageOnce({ orgId, filename, sizeBytes, chunks }: {
  orgId: number
  filename: string
  sizeBytes: number
  chunks: Chunk[]
}): Promise<{ created: number; duplicates: number; skipped?: boolean }> {
  const cap = await articleCapForOrg(orgId)
  const existing = await countArticles(orgId)
  if (existing >= cap) throw new IngestLimitError(kbFullMessage(cap))

  const seen = new Set<string>()
  const distinct = chunks.filter((c) => {
    const key = contentHash(c.question, c.answer)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
  let duplicates = chunks.length - distinct.length
  const matches = await findExactDuplicates(
    getDb(),
    orgId,
    distinct.map((c) => ({ question: c.question, answer: c.answer, sectionHeading: c.heading })),
  )
  const fresh = distinct.filter((_, i) => matches[i] == null)
  duplicates += distinct.length - fresh.length
  const kept = applyPageCaps(fresh).slice(0, cap - existing)

  const embedded = kept.length > 0 ? await embedInBatches(kept.map((c) => `${c.question}\n\n${c.answer}`), orgId) : null
  const rows = kept.map((c, i) => ({
    question: c.question,
    answer: c.answer,
    sectionHeading: c.heading,
    embedding: embedded!.embeddings[i],
    model: embedded!.model,
  }))

  const saved = await getDb().transaction(async (tx) => {
    if (embedded) await assertEmbeddingModelPinned(tx, orgId, embedded.model)
    const source = await insertUrlSource(tx, { orgId, filename, sizeBytes })
    if (!source.created) return null
    const result = await createArticlesFromSourceWithinCap(tx, rows, orgId, source.id, cap)
    if ('overCap' in result) throw new IngestLimitError(kbFullMessage(cap))
    await setSourceChunkCount(tx, source.id, result.created)
    return result
  })
  if (!saved) return { created: 0, duplicates: 0, skipped: true }
  forgetArticleReviewStateCounts(orgId)
  return { created: saved.created, duplicates: duplicates + saved.duplicates }
}

/** Count one page against today's website import limits, or refuse when they are used up. */
async function reserveSinglePage(orgId: number): Promise<void> {
  const limits = await siteLimitsForOrg(orgId)
  const { granted } = await getDb().transaction((tx) =>
    reservePages(tx, orgId, 1, { org: limits.dailyPages, platform: limits.platformDailyPages }),
  )
  if (granted === 0) throw new IngestLimitError("Today's import limit is reached. Try again tomorrow.")
}

/** True when a source for this page already exists, under its canonical name or the raw name older imports used. */
async function sourceExists(orgId: number, canonical: string, raw?: string): Promise<boolean> {
  if (await getKBSourceByFilename(orgId, canonical)) return true
  return raw !== undefined && raw !== canonical ? Boolean(await getKBSourceByFilename(orgId, raw)) : false
}

/** Validate a typed address, then scrape it and save each heading section as a KB article. */
export async function ingestUrl(rawUrl: string, orgId: number): Promise<{ created: number; duplicates?: number; skipped?: boolean }> {
  const url = await assertImportableUrl(rawUrl, { resolveDns: !MOCK_EXTERNALS })
  return ingestValidatedUrl(url, orgId, rawUrl.trim())
}

/**
 * Scrape one address that has already been through assertImportableUrl and
 * save each heading section as a KB article. The caller does the validation
 * (and its DNS lookup) once; the type makes sure it was done. `rawUrl` is the
 * address as typed, used to recognise a page imported under that spelling by
 * an earlier version.
 */
export async function ingestValidatedUrl(
  url: ValidatedImportUrl,
  orgId: number,
  rawUrl?: string,
): Promise<{ created: number; duplicates?: number; skipped?: boolean }> {
  // Refuse before scraping when this workspace has no usable embedding provider.
  await assertEmbeddingAvailable(orgId)
  if (MOCK_EXTERNALS) {
    const mockMd = `## Mock Page\n\nThis is mock content for ${url}. It contains enough text to be chunked into a KB article for testing purposes.`
    if (await sourceExists(orgId, url, rawUrl)) return { created: 0, skipped: true }
    const chunks = chunkMarkdown(mockMd, 'Mock Page')
    return importPageAtomically({ orgId, filename: url, sizeBytes: mockMd.length, chunks })
  }

  // Skip if already ingested
  if (await sourceExists(orgId, url, rawUrl)) return { created: 0, skipped: true }

  // A page that is read counts against the day's limits whether or not it
  // turns out to hold anything, so check them before spending a scrape.
  await reserveSinglePage(orgId)
  const app = makeClient()

  // Service errors are logged here, once, with their stage; callers map them
  // to a user message without logging them again.
  let result
  try {
    result = await app.scrapeUrl(url, { formats: ['markdown'] })
  } catch (err) {
    logScrapeError(err, { orgId, stage: 'scrape' })
    throw err
  }
  if (!('markdown' in result) || !result.markdown) {
    throw new ScrapeEmptyError()
  }

  // Chunk first, then create the source row only as part of saving, so a
  // failure never leaves a source behind that blocks a retry.
  const title = (result as { metadata?: { title?: string } }).metadata?.title ?? url
  const chunks = chunkMarkdown(result.markdown, title)
  return importPageAtomically({ orgId, filename: url, sizeBytes: result.markdown.length, chunks })
}
