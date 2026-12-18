import { describe, it, expect, vi, beforeEach } from 'vitest'
import { drizzle } from 'drizzle-orm/pg-proxy'

/**
 * The article list and text search name their columns and leave out the four
 * embedding columns, so a page of articles never carries a vector per row.
 * Driven through drizzle's pg-proxy driver, so the statement is the real SQL.
 */

let statements: string[]
let statementParams: unknown[][]
let proxyRows: unknown[][] = []

beforeEach(() => {
  statements = []
  statementParams = []
  proxyRows = []
  const db = drizzle(async (sqlText: string, params: unknown[]) => {
    statementParams.push(params)
    statements.push(sqlText.replace(/\s+/g, ' ').trim().toLowerCase())
    return { rows: proxyRows }
  })
  vi.doMock('@/lib/db/drizzle', () => ({ getDb: () => db }))
  vi.resetModules()
})

const EMBEDDING_KEYS = ['embedding', 'embeddingVec', 'embeddingNext', 'embeddingVecNext']

describe('kbArticleListColumns', () => {
  it('holds no embedding key and keeps the sort column', async () => {
    const { kbArticleListColumns } = await import('@/lib/db/queries/kb')
    const keys = Object.keys(kbArticleListColumns)
    for (const k of EMBEDDING_KEYS) expect(keys).not.toContain(k)
    expect(keys).toContain('sortAt')
    expect(keys).toContain('question')
  })
})

describe('article list selects', () => {
  it('the article list select does not select any embedding column', async () => {
    const { listedArticlesQuery } = await import('@/lib/db/queries/kb')
    await listedArticlesQuery(1)
    const select = statements[0].slice(0, statements[0].indexOf(' from '))
    expect(select).not.toContain('embedding')
    expect(select).toContain('"question"')
  })

  it('textSearchArticles does not select any embedding column', async () => {
    const { textSearchArticles } = await import('@/lib/db/queries/kb')
    await textSearchArticles('refund', 5, 1)
    const select = statements[0].slice(0, statements[0].indexOf(' from '))
    expect(select).not.toContain('embedding')
    expect(select).toContain('"answer"')
  })

  it.each([
    ['ticket', [42, 7]],
    ['source page', [13, 2, 7]],
  ] as const)('loads an article by %s without fetching its vectors', async (kind, expected) => {
    const { getArticleBySourceTicket, getArticleBySourceAndPage } = await import('@/lib/db/queries/kb')
    const result = kind === 'ticket' ? await getArticleBySourceTicket(42, 7) : await getArticleBySourceAndPage(13, 2, 7)
    expect(result).toBeNull()
    const select = statements[0].slice(0, statements[0].indexOf(' from '))
    expect(select).toContain('"question"')
    expect(select).not.toContain('embedding')
    expect(statementParams[0]).toEqual(expect.arrayContaining([...expected]))
  })

  it.each([
    ['%', '%\\%%'],
    ['a_b', '%a\\_b%'],
  ])('textSearchArticles matches %j as literal text', async (query, pattern) => {
    const { textSearchArticles } = await import('@/lib/db/queries/kb')
    await textSearchArticles(query, 5, 1)
    expect(statementParams[0]).toContain(pattern)
  })
})

describe('article list row mapping', () => {
  // One superseded, verified article with every joined value present, in the
  // select order: the list columns first, then the six joined values.
  function mockRow(): unknown[] {
    const article: Record<string, unknown> = {
      id: 7,
      orgId: 1,
      question: 'How do refunds work?',
      answer: 'Refunds post within five days.',
      model: 'model-a',
      modelNext: null,
      sourceTicketId: 42,
      sourceId: null,
      sourcePage: null,
      sourceFileId: null,
      sourceDocId: null,
      published: 1,
      createdBy: 3,
      verifiedAt: '2026-01-02T00:00:00.000Z',
      verifiedBy: 3,
      verifiedContentHash: 'stale-hash',
      verificationNote: 'checked',
      docsChangedAt: null,
      docsChangedSource: null,
      reviewState: 'superseded',
      reviewStateAt: '2026-01-03T00:00:00.000Z',
      reviewStateBy: 4,
      reviewNote: 'old note',
      supersededByArticleId: 9,
      supersededByUrl: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-04T00:00:00.000Z',
      sortAt: '2026-01-04T00:00:00.000Z',
    }
    return [...Object.values(article), 1234, 'Verifier Name', 'v@example.com', null, 'rev@example.com', 'Refund policy']
  }

  it('maps ticket number, verification, review and replacement question', async () => {
    proxyRows = [mockRow()]
    const { listedArticlesQuery, toListedArticle } = await import('@/lib/db/queries/kb')
    const result = (await listedArticlesQuery(1)).map(toListedArticle)
    expect(result).toMatchInlineSnapshot(`
      [
        {
          "answer": "Refunds post within five days.",
          "created_at": "2026-01-01T00:00:00.000Z",
          "id": 7,
          "published": 1,
          "question": "How do refunds work?",
          "related_docs_changed": null,
          "review": {
            "at": "2026-01-03T00:00:00.000Z",
            "by_name": "rev@example.com",
            "note": null,
            "replacement": {
              "article_id": 9,
              "kind": "article",
              "question": "Refund policy",
            },
            "state": "superseded",
          },
          "source_id": null,
          "source_page": null,
          "source_ticket_id": 42,
          "source_ticket_number": 1234,
          "updated_at": "2026-01-04T00:00:00.000Z",
          "verification": {
            "note": "checked",
            "status": "changed",
            "verified_at": "2026-01-02T00:00:00.000Z",
            "verified_by": 3,
            "verified_by_name": "Verifier Name",
          },
        },
      ]
    `)
  })
})
