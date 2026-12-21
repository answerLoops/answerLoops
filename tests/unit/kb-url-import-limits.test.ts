import { describe, it, expect, vi, beforeEach } from 'vitest'

const h = vi.hoisted(() => ({
  mapUrl: vi.fn(),
  batchScrape: vi.fn(),
  scrapeUrl: vi.fn(),
  embed: vi.fn(),
  assertEmbeddingAvailable: vi.fn(),
  countArticles: vi.fn(),
  articleCap: vi.fn(),
  insertWithinCap: vi.fn(),
  insertManyWithinCap: vi.fn(),
  insertUrlSource: vi.fn(),
  setChunkCount: vi.fn(),
  assertPinned: vi.fn(),
  reservePages: vi.fn(),
  siteLimits: vi.fn(),
  findExactDuplicates: vi.fn(),
  createKBSource: vi.fn(),
  deleteKBSource: vi.fn(),
  updateChunkCount: vi.fn(),
  getByFilename: vi.fn(),
  getExisting: vi.fn(),
  lookup: vi.fn(),
  rateLimitShared: vi.fn(),
  requireOrgAccess: vi.fn(),
}))

vi.mock('node:dns/promises', () => ({ lookup: h.lookup }))
vi.mock('@mendable/firecrawl-js', () => ({
  SdkError: class SdkError extends Error {
    status?: number
    code?: string
    details?: unknown
    constructor(message: string, status?: number, code?: string, details?: unknown) {
      super(message)
      this.name = 'SdkError'
      this.status = status
      this.code = code
      this.details = details
    }
  },
  default: class {
    mapUrl = h.mapUrl
    batchScrape = h.batchScrape
    scrapeUrl = h.scrapeUrl
  },
}))
vi.mock('@/lib/mock-mode', () => ({ MOCK_EXTERNALS: false }))
vi.mock('@/lib/ai/embed', () => ({
  embedTextWithModel: async (t: string) => ({ embedding: await h.embed(t), model: 'm' }),
  embedTexts: async (texts: string[]) => ({ embeddings: await Promise.all(texts.map((t) => h.embed(t))), tokens: 0, model: 'm' }),
  assertEmbeddingAvailable: h.assertEmbeddingAvailable,
}))
vi.mock('@/lib/kb/limits', () => ({ articleCapForOrg: h.articleCap }))
vi.mock('@/lib/db/queries/kb', () => ({ countArticles: h.countArticles }))
// The exact-duplicate lookup and the database handle it needs: nothing is a duplicate unless a test says so.
vi.mock('@/lib/db/drizzle', () => ({ getDb: () => ({ transaction: async (fn: (tx: object) => unknown) => fn({}) }) }))
vi.mock('@/lib/db/queries/kb-duplicates', () => ({ findExactDuplicates: h.findExactDuplicates }))
vi.mock('@/lib/db/queries/kb-article-cap', () => ({
  createArticleFromSourceWithinCap: h.insertWithinCap,
  createArticlesFromSourceWithinCap: h.insertManyWithinCap,
  assertEmbeddingModelPinned: h.assertPinned,
}))
vi.mock('@/lib/db/queries/kb-scrape-usage', () => ({ reservePages: h.reservePages }))
vi.mock('@/lib/kb/site-limits', () => ({ siteLimitsForOrg: h.siteLimits }))
vi.mock('@/lib/db/queries/kb-sources', () => ({
  createKBSource: h.createKBSource,
  deleteKBSource: h.deleteKBSource,
  updateKBSourceChunkCount: h.updateChunkCount,
  getKBSourceByFilename: h.getByFilename,
  getExistingSourceFilenames: h.getExisting,
  insertUrlSource: h.insertUrlSource,
  setSourceChunkCount: h.setChunkCount,
}))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('@/lib/ratelimit', () => ({ rateLimitShared: h.rateLimitShared }))
vi.mock('@/lib/auth/org', () => ({ requireOrgAccess: h.requireOrgAccess }))

import { logger } from '@/lib/logger'
import { SdkError } from '@mendable/firecrawl-js'
import { chunkMarkdown, ingestUrl, IngestLimitError } from '@/lib/ingest/url'

const PUBLIC = [{ address: '93.184.216.34', family: 4 }]
const para = (n: number) => 'word '.repeat(n).trim()
// A page with `sections` h2 sections, each long enough to be its own chunk.
const page = (sections: number, url: string) => ({
  markdown: Array.from({ length: sections }, (_, i) => `## Section ${i}\n\n${para(30)}`).join('\n\n'),
  metadata: { sourceURL: url, title: 'T' },
})

// Distinct from the shipped default so the tests prove the cap is read, not assumed.
const CAP = 1234

let nextSourceId = 1
beforeEach(() => {
  vi.clearAllMocks()
  process.env.FIRECRAWL_API_KEY = 'test'
  nextSourceId = 1
  h.lookup.mockResolvedValue(PUBLIC)
  h.assertEmbeddingAvailable.mockResolvedValue(undefined)
  h.articleCap.mockResolvedValue(CAP)
  h.countArticles.mockResolvedValue(0)
  h.embed.mockResolvedValue([0.1])
  h.insertWithinCap.mockResolvedValue({ id: 1 })
  h.insertUrlSource.mockImplementation(async () => ({ id: nextSourceId++, created: true }))
  h.insertManyWithinCap.mockImplementation(async (_tx: unknown, rows: unknown[]) => ({ created: rows.length, duplicates: 0 }))
  h.setChunkCount.mockResolvedValue(undefined)
  h.assertPinned.mockResolvedValue(undefined)
  h.siteLimits.mockResolvedValue({ pageCap: 5000, dailyPages: null, platformDailyPages: null })
  h.reservePages.mockResolvedValue({ granted: 1, blockedBy: null })
  h.findExactDuplicates.mockImplementation(async (_db: unknown, _org: number, items: unknown[]) => items.map(() => null))
  h.createKBSource.mockImplementation(async () => ({ id: nextSourceId++ }))
  h.deleteKBSource.mockResolvedValue(undefined)
  h.updateChunkCount.mockResolvedValue(undefined)
  h.getByFilename.mockResolvedValue(null)
  h.getExisting.mockResolvedValue(new Set())
})

describe('chunkMarkdown: heading and title length', () => {
  it('clamps an oversized heading to 300 characters', () => {
    const md = `## ${'h'.repeat(5000)}\n\n${para(30)}`
    const [chunk] = chunkMarkdown(md, 'T')
    expect(chunk.question.length).toBe(300)
  })

  it('clamps the fallback page title for heading-less pages', () => {
    const [chunk] = chunkMarkdown(para(40), 't'.repeat(900))
    expect(chunk.question.length).toBe(300)
  })

  it('clamps the title used when a heading is empty', () => {
    const chunks = chunkMarkdown(`##  \n\n${para(30)}`, 'x'.repeat(500))
    expect(chunks[0].question.length).toBe(300)
  })

  it('leaves normal headings untouched, after the page title', () => {
    const [chunk] = chunkMarkdown(`## Reset your password\n\n${para(30)}`, 'T')
    expect(chunk.question).toBe('T › Reset your password')
  })
})

describe('concurrent imports of the same URL', () => {
  it('reports a single page as already imported without adding any articles', async () => {
    const url = 'https://docs.example.com/page'
    h.scrapeUrl.mockResolvedValue(page(1, url))
    h.insertUrlSource.mockResolvedValueOnce({ id: 5, created: false })

    await expect(ingestUrl(url, 1)).resolves.toMatchObject({ created: 0, skipped: true })
    expect(h.insertManyWithinCap).not.toHaveBeenCalled()
    expect(h.deleteKBSource).not.toHaveBeenCalled()
  })

})

describe('one page: repeated sections and its own allowance', () => {

  it('embeds a section repeated within one page once and counts the repeat as a duplicate', async () => {
    const section = `## Same\n\n${para(30)}`
    h.scrapeUrl.mockResolvedValue({
      markdown: `${section}\n\n## Other\n\n${para(31)}\n\n${section}`,
      metadata: { sourceURL: 'https://docs.example.com/x', title: 'T' },
    })
    const result = await ingestUrl('https://docs.example.com/x', 1)
    expect(h.embed).toHaveBeenCalledTimes(2)
    expect(h.insertManyWithinCap.mock.calls[0][1]).toHaveLength(2)
    expect(result).toMatchObject({ created: 2, duplicates: 1 })
    // The repeat never reaches the workspace lookup either.
    expect(h.findExactDuplicates.mock.calls[0][2]).toHaveLength(2)
  })

  it('gives a single-page import its own fresh allowance', async () => {
    h.scrapeUrl.mockResolvedValue({ ...page(200, 'https://docs.example.com/x') })
    await ingestUrl('https://docs.example.com/x', 1)
    expect(h.insertManyWithinCap.mock.calls[0][1]).toHaveLength(150)
  })
})

describe('URL validation inside imports', () => {
  it('refuses a typed URL with an IP literal before any request is made', async () => {
    await expect(ingestUrl('http://127.0.0.1/', 1)).rejects.toThrow()
    expect(h.scrapeUrl).not.toHaveBeenCalled()
  })

  it('refuses a typed URL whose host resolves to a private address', async () => {
    h.lookup.mockResolvedValue([{ address: '10.0.0.4', family: 4 }])
    await expect(ingestUrl('https://docs.example.com/', 1)).rejects.toThrow()
    expect(h.scrapeUrl).not.toHaveBeenCalled()
  })

})

describe('import action: errors from the import service', () => {
  const MARKER = 'provider-detail-marker'
  const run = async () => {
    h.requireOrgAccess.mockResolvedValue({ ok: true, orgId: 9 })
    h.rateLimitShared.mockResolvedValue({ ok: true, retryAfterMs: 0 })
    const { ingestUrlAction } = await import('@/lib/actions/ingest-url')
    const fd = new FormData()
    fd.set('url', 'https://docs.example.com/x')
    fd.set('mode', 'page')
    return ingestUrlAction(null, fd)
  }

  it('tells the user to wait when the import service is busy', async () => {
    h.scrapeUrl.mockRejectedValue(new SdkError(`busy ${MARKER}`, 429, 'BUSY', { note: MARKER }))
    const res = await run()
    expect(res.error).toBe(
      'Import rate limit exceeded. Wait a minute and try again, or use Single page mode instead of Entire site.',
    )
  })

  it('shows a generic message and logs no error text for other service errors', async () => {
    h.scrapeUrl.mockRejectedValue(new SdkError(`failed ${MARKER}`, 500, 'UPSTREAM', { note: MARKER }))
    const res = await run()
    expect(res.error).toBe('Import failed. Check the URL and try again.')
    const serialized = JSON.stringify([
      ...vi.mocked(logger.warn).mock.calls,
      ...vi.mocked(logger.error).mock.calls,
      ...vi.mocked(logger.info).mock.calls,
    ])
    expect(serialized).not.toContain(MARKER)
    const call = vi.mocked(logger.warn).mock.calls.find(([msg]) => msg === 'scrape request failed')
    expect(call![1]).toEqual({
      module: 'ingest/scrape-errors',
      name: 'SdkError',
      status: 500,
      code: 'UPSTREAM',
      orgId: 9,
      stage: 'scrape',
    })
    // Logged once, at the place it happened.
    expect(vi.mocked(logger.warn).mock.calls.filter(([msg]) => msg === 'scrape request failed')).toHaveLength(1)
  })

  it('shows the generic message and logs no address or service name when a page scrape returns no content', async () => {
    h.scrapeUrl.mockResolvedValue({ markdown: '' })
    const res = await run()
    expect(res.error).toBe('Import failed. Check the URL and try again.')
    const serialized = JSON.stringify([
      ...vi.mocked(logger.warn).mock.calls,
      ...vi.mocked(logger.error).mock.calls,
      ...vi.mocked(logger.info).mock.calls,
    ])
    expect(serialized).not.toContain('docs.example.com')
    expect(serialized.toLowerCase()).not.toContain('firecrawl')
  })

})

describe('one address check per import', () => {
  it('looks the host up once when the action runs a single-page import', async () => {
    h.requireOrgAccess.mockResolvedValue({ ok: true, orgId: 9 })
    h.rateLimitShared.mockResolvedValue({ ok: true, retryAfterMs: 0 })
    h.scrapeUrl.mockResolvedValue(page(1, 'https://docs.example.com/x'))
    const { ingestUrlAction } = await import('@/lib/actions/ingest-url')
    const fd = new FormData()
    fd.set('url', 'https://docs.example.com/x')
    fd.set('mode', 'page')
    await ingestUrlAction(null, fd)
    expect(h.lookup).toHaveBeenCalledTimes(1)
    expect(h.scrapeUrl).toHaveBeenCalledTimes(1)
  })

  it('still checks the address when ingestUrl is called directly', async () => {
    await expect(ingestUrl('http://10.0.0.1/', 1)).rejects.toThrow()
    h.scrapeUrl.mockResolvedValue(page(1, 'https://docs.example.com/x'))
    await ingestUrl('https://docs.example.com/x', 1)
    expect(h.lookup).toHaveBeenCalledTimes(1)
  })
})

describe('duplicate detection uses the canonical address', () => {

  it('stores new sources under the canonical address', async () => {
    h.scrapeUrl.mockResolvedValue(page(1, 'https://docs.example.com/'))
    await ingestUrl('https://Docs.Example.com', 1)
    expect(h.insertUrlSource.mock.calls[0][1]).toMatchObject({ orgId: 1, filename: 'https://docs.example.com/' })
  })

  it('skips a single-page import already stored under the typed spelling', async () => {
    h.getByFilename.mockImplementation(async (_org: number, name: string) => (name === 'https://Docs.Example.com' ? { id: 5 } : null))
    const result = await ingestUrl('https://Docs.Example.com', 1)
    expect(result).toEqual({ created: 0, skipped: true })
    expect(h.scrapeUrl).not.toHaveBeenCalled()
  })

})

describe('a page is saved whole or not at all', () => {
  it('writes nothing when embedding fails, so a retry is not skipped', async () => {
    h.scrapeUrl.mockResolvedValue(page(3, 'https://docs.example.com/x'))
    h.embed.mockRejectedValue(new Error('embedding backend down'))
    await expect(ingestUrl('https://docs.example.com/x', 1)).rejects.toThrow('embedding backend down')
    expect(h.insertUrlSource).not.toHaveBeenCalled()
    expect(h.insertManyWithinCap).not.toHaveBeenCalled()
    expect(h.setChunkCount).not.toHaveBeenCalled()
  })

  it('refuses before embedding when the knowledge base is already full', async () => {
    h.scrapeUrl.mockResolvedValue(page(3, 'https://docs.example.com/x'))
    h.countArticles.mockResolvedValue(CAP)
    await expect(ingestUrl('https://docs.example.com/x', 1)).rejects.toBeInstanceOf(IngestLimitError)
    await expect(ingestUrl('https://docs.example.com/x', 1)).rejects.toThrow(`Knowledge base is full (${CAP.toLocaleString('en-US')} articles)`)
    expect(h.articleCap).toHaveBeenCalledWith(1)
    expect(h.embed).not.toHaveBeenCalled()
    expect(h.insertUrlSource).not.toHaveBeenCalled()
  })

  it('records the chunk count in the same transaction as the articles', async () => {
    h.scrapeUrl.mockResolvedValue(page(3, 'https://docs.example.com/x'))
    await expect(ingestUrl('https://docs.example.com/x', 1)).resolves.toMatchObject({ created: 3 })
    expect(h.insertManyWithinCap).toHaveBeenCalledTimes(1)
    expect(h.setChunkCount).toHaveBeenCalledWith(expect.anything(), 1, 3)
  })

  it('does not create a source when the scrape itself fails', async () => {
    h.scrapeUrl.mockRejectedValue(new Error('scrape failed'))
    await expect(ingestUrl('https://docs.example.com/x', 1)).rejects.toThrow()
    expect(h.insertUrlSource).not.toHaveBeenCalled()
  })

  it('embeds the page again once when the embedding model changed before it was saved', async () => {
    h.scrapeUrl.mockResolvedValue(page(2, 'https://docs.example.com/x'))
    const { EmbeddingModelChangedError } = await import('@/lib/ingest/embed-batch')
    h.assertPinned.mockRejectedValueOnce(new EmbeddingModelChangedError())
    await expect(ingestUrl('https://docs.example.com/x', 1)).resolves.toMatchObject({ created: 2 })
    expect(h.embed).toHaveBeenCalledTimes(4)
    expect(h.insertManyWithinCap).toHaveBeenCalledTimes(1)
  })
})

describe('daily page allowance for a single page', () => {
  it('counts the page against the day before scraping it', async () => {
    h.scrapeUrl.mockResolvedValue(page(1, 'https://docs.example.com/x'))
    h.siteLimits.mockResolvedValue({ pageCap: 5000, dailyPages: 40, platformDailyPages: 900 })
    await ingestUrl('https://docs.example.com/x', 1)
    expect(h.reservePages).toHaveBeenCalledWith(expect.anything(), 1, 1, { org: 40, platform: 900 })
  })

  it('refuses without scraping when the day is used up', async () => {
    h.reservePages.mockResolvedValue({ granted: 0, blockedBy: 'org' })
    await expect(ingestUrl('https://docs.example.com/x', 1)).rejects.toThrow("Today's import limit is reached. Try again tomorrow.")
    expect(h.scrapeUrl).not.toHaveBeenCalled()
  })

  it('does not count a page that is already imported', async () => {
    h.getByFilename.mockResolvedValue({ id: 5 })
    await expect(ingestUrl('https://docs.example.com/x', 1)).resolves.toEqual({ created: 0, skipped: true })
    expect(h.reservePages).not.toHaveBeenCalled()
  })
})

describe('article ceiling is enforced by the insert', () => {
  it('rolls the page back when the insert finds the workspace over its limit', async () => {
    h.scrapeUrl.mockResolvedValue(page(5, 'https://docs.example.com/x'))
    h.insertManyWithinCap.mockResolvedValue({ overCap: true })
    await expect(ingestUrl('https://docs.example.com/x', 1)).rejects.toBeInstanceOf(IngestLimitError)
    expect(h.insertManyWithinCap.mock.calls[0][4]).toBe(CAP)
    expect(h.setChunkCount).not.toHaveBeenCalled()
  })

  it('keeps only as many sections as the workspace has room for', async () => {
    h.scrapeUrl.mockResolvedValue(page(5, 'https://docs.example.com/x'))
    h.countArticles.mockResolvedValue(CAP - 2)
    await ingestUrl('https://docs.example.com/x', 1)
    expect(h.insertManyWithinCap.mock.calls[0][1]).toHaveLength(2)
  })
})

describe('rate-limit keys', () => {
  it('url import and the shared ingest budget use different keys', async () => {
    h.requireOrgAccess.mockResolvedValue({ ok: true, orgId: 9 })
    h.rateLimitShared.mockResolvedValue({ ok: true, retryAfterMs: 0 })
    h.scrapeUrl.mockResolvedValue(page(1, 'https://docs.example.com/x'))

    const { ingestUrlAction } = await import('@/lib/actions/ingest-url')
    const fd = new FormData()
    fd.set('url', 'https://docs.example.com/x')
    fd.set('mode', 'page')
    await ingestUrlAction(null, fd)
    const actionKey = h.rateLimitShared.mock.calls[0][0]

    h.rateLimitShared.mockClear()
    const { isIngestRateLimited } = await import('@/lib/ingest/limits')
    await isIngestRateLimited(9)
    const ingestKey = h.rateLimitShared.mock.calls[0][0]

    expect(actionKey).toBe('kb-url-import:9')
    expect(ingestKey).toBe('ingest:9')
    expect(actionKey).not.toBe(ingestKey)
  })

  it('returns a readable error for an address that cannot be imported, without calling the importer', async () => {
    h.requireOrgAccess.mockResolvedValue({ ok: true, orgId: 9 })
    h.rateLimitShared.mockResolvedValue({ ok: true, retryAfterMs: 0 })
    const { ingestUrlAction } = await import('@/lib/actions/ingest-url')
    const fd = new FormData()
    fd.set('url', 'http://10.0.0.1/')
    fd.set('mode', 'site')
    const res = await ingestUrlAction(null, fd)
    expect(res.error).toMatch(/website name|public/i)
    expect(h.mapUrl).not.toHaveBeenCalled()
  })

  it('maps a DNS failure to a clean message', async () => {
    h.requireOrgAccess.mockResolvedValue({ ok: true, orgId: 9 })
    h.rateLimitShared.mockResolvedValue({ ok: true, retryAfterMs: 0 })
    h.lookup.mockRejectedValue(new Error('ENOTFOUND'))
    const { ingestUrlAction } = await import('@/lib/actions/ingest-url')
    const fd = new FormData()
    fd.set('url', 'https://does-not-exist.example.com/')
    fd.set('mode', 'page')
    const res = await ingestUrlAction(null, fd)
    expect(res.error).toBe('We could not find that website. Check the address and try again.')
  })
})

describe('exact duplicates in an import', () => {
  it('leaves out a section whose exact text is already in the knowledge base, without embedding it', async () => {
    h.scrapeUrl.mockResolvedValue({ ...page(3, 'https://docs.example.com/x') })
    h.findExactDuplicates.mockImplementation(async (_db: unknown, _org: number, items: { question: string }[]) => items.map((i) => (i.question === 'T › Section 1' ? 9 : null)))
    const result = await ingestUrl('https://docs.example.com/x', 1)
    expect(result).toMatchObject({ created: 2, duplicates: 1 })
    expect(h.embed).toHaveBeenCalledTimes(2)
    expect(h.insertManyWithinCap.mock.calls[0][1]).toHaveLength(2)
  })

  it('counts a section the insert finds is a duplicate (an import racing another)', async () => {
    h.scrapeUrl.mockResolvedValue({ ...page(3, 'https://docs.example.com/x') })
    h.insertManyWithinCap.mockResolvedValueOnce({ created: 2, duplicates: 1 })
    expect(await ingestUrl('https://docs.example.com/x', 1)).toMatchObject({ created: 2, duplicates: 1 })
  })

  it('adds nothing and fails nothing when the whole page is already in the knowledge base', async () => {
    h.scrapeUrl.mockResolvedValue({ ...page(2, 'https://docs.example.com/x') })
    h.findExactDuplicates.mockImplementation(async (_db: unknown, _org: number, items: unknown[]) => items.map(() => 9))
    expect(await ingestUrl('https://docs.example.com/x', 1)).toMatchObject({ created: 0, duplicates: 2 })
    expect(h.embed).not.toHaveBeenCalled()
  })

  it("known duplicates do not use up the page's allowance", async () => {
    h.scrapeUrl.mockResolvedValue(page(250, 'https://docs.example.com/x'))
    h.findExactDuplicates.mockImplementationOnce(async (_db: unknown, _org: number, items: unknown[]) => items.map((_, i) => (i < 100 ? 9 : null)))
    const result = await ingestUrl('https://docs.example.com/x', 1)
    expect(result).toMatchObject({ created: 150, duplicates: 100 })
    expect(h.embed).toHaveBeenCalledTimes(150)
  })

})
