import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  queries: 0,
  rows: [] as { state: string; n: number }[],
  fail: false,
}))

vi.mock('@/lib/db/drizzle', () => ({
  getDb: () => ({
    select: () => ({
      from: () => ({
        where: () => ({
          groupBy: async () => {
            h.queries++
            if (h.fail) throw new Error('database unavailable')
            return h.rows
          },
        }),
      }),
    }),
  }),
}))

import {
  countArticleReviewStates,
  forgetArticleReviewStateCounts,
  resetArticleReviewStateCountsCache,
} from '@/lib/db/queries/kb-list'

describe('countArticleReviewStates cache', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-14T10:00:00Z'))
    h.queries = 0
    h.fail = false
    h.rows = [
      { state: 'current', n: 4 },
      { state: 'needs_review', n: 2 },
    ]
    resetArticleReviewStateCountsCache()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('returns every state, zero when absent, plus the total', async () => {
    expect(await countArticleReviewStates(1)).toEqual({ all: 6, current: 4, needs_review: 2, superseded: 0 })
  })

  it('does not query again within 30 seconds, and does after', async () => {
    await countArticleReviewStates(1)
    vi.advanceTimersByTime(29_999)
    await countArticleReviewStates(1)
    expect(h.queries).toBe(1)
    vi.advanceTimersByTime(1)
    await countArticleReviewStates(1)
    expect(h.queries).toBe(2)
  })

  it('caches separately per workspace and per resolutions-only setting', async () => {
    await countArticleReviewStates(1)
    await countArticleReviewStates(1, { resolutionsOnly: true })
    await countArticleReviewStates(2)
    expect(h.queries).toBe(3)
    await countArticleReviewStates(1, { resolutionsOnly: false })
    await countArticleReviewStates(1, { resolutionsOnly: true })
    await countArticleReviewStates(2)
    expect(h.queries).toBe(3)
  })

  it('does not let a caller change what the next caller reads', async () => {
    const first = await countArticleReviewStates(1)
    first.current = 999
    expect((await countArticleReviewStates(1)).current).toBe(4)
  })

  it('does not keep a failed query: the error reaches the caller and the next call asks again', async () => {
    h.fail = true
    await expect(countArticleReviewStates(1)).rejects.toThrow('database unavailable')
    h.fail = false
    expect((await countArticleReviewStates(1)).all).toBe(6)
    expect(h.queries).toBe(2)
  })

  it('stays bounded when many workspaces are read', async () => {
    for (let org = 1; org <= 1_100; org++) await countArticleReviewStates(org)
    expect(h.queries).toBe(1_100)
    // The oldest entries were dropped to stay within the cap; recent ones are still kept.
    await countArticleReviewStates(1_100)
    expect(h.queries).toBe(1_100)
    await countArticleReviewStates(1)
    expect(h.queries).toBe(1_101)
  })

  it('counts again for both resolutions-only settings after a workspace is forgotten', async () => {
    await countArticleReviewStates(1)
    await countArticleReviewStates(1, { resolutionsOnly: true })
    expect(h.queries).toBe(2)

    h.rows = [{ state: 'current', n: 1 }]
    forgetArticleReviewStateCounts(1)

    expect((await countArticleReviewStates(1)).all).toBe(1)
    expect((await countArticleReviewStates(1, { resolutionsOnly: true })).all).toBe(1)
    expect(h.queries).toBe(4)
  })

  it('keeps other workspaces cached when one is forgotten', async () => {
    await countArticleReviewStates(1)
    await countArticleReviewStates(2)
    await countArticleReviewStates(2, { resolutionsOnly: true })
    expect(h.queries).toBe(3)

    forgetArticleReviewStateCounts(1)

    await countArticleReviewStates(2)
    await countArticleReviewStates(2, { resolutionsOnly: true })
    expect(h.queries).toBe(3)
  })

  it('forgetting a workspace that was never cached does nothing', () => {
    expect(() => forgetArticleReviewStateCounts(99)).not.toThrow()
  })
})
