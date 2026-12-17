import { describe, it, expect, vi, afterEach } from 'vitest'
import { notionSearchAll } from '@/lib/notion/client'

// The search reads at most 2,000 pages and 500 databases. A capped flag makes
// a sync with Notion articles live keep them rather than rebuild, so it may be
// set only when the listing really left something out: a workspace of exactly
// 2,000 pages or 500 databases is read in full and must still refresh.

afterEach(() => vi.unstubAllGlobals())

const MAX_PAGES = 2000
const MAX_DATABASES = 500

/**
 * A stand-in for Notion's /search: `counts` objects of each kind, served 100
 * at a time. `moreAfterEnd` makes the last page still say has_more, as Notion
 * can when results are added while a listing runs.
 */
function searchServer(counts: { page: number; database: number }, moreAfterEnd = { page: false, database: false }) {
  return vi.fn(async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as { filter: { value: 'page' | 'database' }; page_size: number; start_cursor?: string }
    const kind = body.filter.value
    const start = body.start_cursor ? Number(body.start_cursor) : 0
    const end = Math.min(start + body.page_size, counts[kind])
    const results = Array.from({ length: end - start }, (_, i) => ({ object: kind, id: `${kind}-${start + i}` }))
    const hasMore = end < counts[kind] || moreAfterEnd[kind]
    return new Response(JSON.stringify({ results, has_more: hasMore, next_cursor: hasMore ? String(end) : null }), { status: 200 })
  })
}

describe('notionSearchAll flags a listing limit only when something was left out', () => {
  it.each([
    { name: 'one page under the page limit', counts: { page: MAX_PAGES - 1, database: 0 }, pagesCapped: false, databasesCapped: false },
    { name: 'exactly the page limit', counts: { page: MAX_PAGES, database: 0 }, pagesCapped: false, databasesCapped: false },
    { name: 'one page over the page limit', counts: { page: MAX_PAGES + 1, database: 0 }, pagesCapped: true, databasesCapped: false },
    { name: 'exactly the database limit', counts: { page: 3, database: MAX_DATABASES }, pagesCapped: false, databasesCapped: false },
    { name: 'one database over the database limit', counts: { page: 3, database: MAX_DATABASES + 1 }, pagesCapped: false, databasesCapped: true },
    { name: 'both limits exactly', counts: { page: MAX_PAGES, database: MAX_DATABASES }, pagesCapped: false, databasesCapped: false },
    { name: 'both limits exceeded', counts: { page: MAX_PAGES + 150, database: MAX_DATABASES + 50 }, pagesCapped: true, databasesCapped: true },
  ])('$name', async ({ counts, pagesCapped, databasesCapped }) => {
    vi.stubGlobal('fetch', searchServer(counts))
    const res = await notionSearchAll('<your-notion-token>')
    expect(res.pages).toHaveLength(Math.min(counts.page, MAX_PAGES))
    expect(res.databases).toHaveLength(Math.min(counts.database, MAX_DATABASES))
    expect({ pagesCapped: res.pagesCapped, databasesCapped: res.databasesCapped }).toEqual({ pagesCapped, databasesCapped })
  })

  it('flags the limit when Notion still offers another page of results after exactly the limit', async () => {
    vi.stubGlobal('fetch', searchServer({ page: MAX_PAGES, database: MAX_DATABASES }, { page: true, database: true }))
    const res = await notionSearchAll('<your-notion-token>')
    expect(res.pages).toHaveLength(MAX_PAGES)
    expect(res.databases).toHaveLength(MAX_DATABASES)
    expect(res).toMatchObject({ pagesCapped: true, databasesCapped: true })
  })

  it('stops asking once the limit is reached', async () => {
    const server = searchServer({ page: MAX_PAGES * 2, database: 0 })
    vi.stubGlobal('fetch', server)
    await notionSearchAll('<your-notion-token>')
    // 20 pages of 100 for pages, 1 for databases.
    expect(server).toHaveBeenCalledTimes(MAX_PAGES / 100 + 1)
  })
})
