import { beforeEach, describe, expect, it, vi } from 'vitest'
import { drizzle } from 'drizzle-orm/pg-proxy'

/**
 * The article list's review-state counts are cached for a short time per
 * workspace. Every query helper that changes which published articles exist,
 * or their review state, clears that workspace's entry after the write
 * commits, and leaves it alone when the write fails or changes nothing.
 * Statements run through drizzle's pg-proxy driver; rows are scripted per test.
 */

const h = vi.hoisted(() => ({
  forget: vi.fn(),
  failOn: null as string | null,
  rows: (_sql: string): unknown[][] => [],
}))

vi.mock('@/lib/db/queries/kb-list-counts-cache', () => ({
  forgetArticleReviewStateCounts: h.forget,
}))

vi.mock('@/lib/db/drizzle', () => {
  const fakeDb = drizzle(async (sqlText: string) => {
    const text = sqlText.replace(/\s+/g, ' ').trim().toLowerCase()
    if (h.failOn && text.includes(h.failOn)) throw new Error('database unavailable')
    return { rows: h.rows(text) }
  })
  const db = Object.assign(Object.create(fakeDb), {
    transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(fakeDb),
  })
  return { getDb: () => db }
})

const kb = await import('@/lib/db/queries/kb')
const bulk = await import('@/lib/db/queries/kb-bulk-delete')
const reviewState = await import('@/lib/db/queries/kb-review-state')

beforeEach(() => {
  h.forget.mockReset()
  h.failOn = null
  h.rows = () => []
})

describe('deleteArticle', () => {
  it('forgets the workspace counts after the delete', async () => {
    await kb.deleteArticle(5, 7)
    expect(h.forget).toHaveBeenCalledExactlyOnceWith(7)
  })

  it('leaves the counts alone when the delete fails', async () => {
    h.failOn = 'delete from "kb_articles"'
    await expect(kb.deleteArticle(5, 7)).rejects.toThrow()
    expect(h.forget).not.toHaveBeenCalled()
  })
})

describe('bulkDeleteKb', () => {
  it('forgets the workspace counts when rows were deleted', async () => {
    h.rows = () => [[1], [2]]
    await bulk.bulkDeleteKb(7, 'article', [1, 2])
    expect(h.forget).toHaveBeenCalledExactlyOnceWith(7)
  })

  it('forgets the workspace counts when sources are deleted, since their articles go too', async () => {
    h.rows = () => [[10]]
    await bulk.bulkDeleteKb(7, 'source', [10])
    expect(h.forget).toHaveBeenCalledExactlyOnceWith(7)
  })

  it('leaves the counts alone when nothing was deleted', async () => {
    await bulk.bulkDeleteKb(7, 'article', [1])
    expect(h.forget).not.toHaveBeenCalled()
  })

  it('leaves the counts alone when the delete fails', async () => {
    h.failOn = 'delete from kb_articles'
    await expect(bulk.bulkDeleteKb(7, 'article', [1])).rejects.toThrow()
    expect(h.forget).not.toHaveBeenCalled()
  })
})

describe('createArticle', () => {
  const input = { question: 'How do I reset?', answer: 'Use the link.', embedding: [0.1, 0.2], model: 'test-model' }

  // Every column null is enough for the new row to map back to an article.
  it('forgets the workspace counts after the article commits', async () => {
    h.rows = (text) => (text.startsWith('insert into "kb_articles"') ? [Array(80).fill(null)] : [])
    await kb.createArticle(input, 7)
    expect(h.forget).toHaveBeenCalledExactlyOnceWith(7)
  })

  it('leaves the counts alone when the write fails partway', async () => {
    h.rows = (text) => (text.startsWith('insert into "kb_articles"') ? [Array(80).fill(null)] : [])
    h.failOn = 'insert into "kb_article_events"'
    await expect(kb.createArticle(input, 7)).rejects.toThrow()
    expect(h.forget).not.toHaveBeenCalled()
  })
})

describe('review state changes', () => {
  const locked = (text: string) => text.startsWith('select "id", "question", "answer", "review_state"')

  it('forgets the workspace counts after a state change is written', async () => {
    h.rows = (text) => (locked(text) ? [[3, 'Q', 'A', 'current']] : [])
    const result = await reviewState.flagArticleForReview({ articleId: 3, userId: 1 }, 7)
    expect(result).toEqual({ ok: true })
    expect(h.forget).toHaveBeenCalledExactlyOnceWith(7)
  })

  it('leaves the counts alone when the article is not in an allowed state', async () => {
    h.rows = (text) => (locked(text) ? [[3, 'Q', 'A', 'superseded']] : [])
    const result = await reviewState.flagArticleForReview({ articleId: 3, userId: 1 }, 7)
    expect(result).toEqual({ ok: false, reason: 'wrong_state' })
    expect(h.forget).not.toHaveBeenCalled()
  })

  it('leaves the counts alone when the article is not found', async () => {
    const result = await reviewState.flagArticleForReview({ articleId: 3, userId: 1 }, 7)
    expect(result).toEqual({ ok: false, reason: 'not_found' })
    expect(h.forget).not.toHaveBeenCalled()
  })

  it('leaves the counts alone when the update fails', async () => {
    h.rows = (text) => (locked(text) ? [[3, 'Q', 'A', 'current']] : [])
    h.failOn = 'update "kb_articles"'
    await expect(
      reviewState.flagArticleForReview({ articleId: 3, userId: 1 }, 7)
    ).rejects.toThrow()
    expect(h.forget).not.toHaveBeenCalled()
  })
})
