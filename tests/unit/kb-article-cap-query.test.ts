import { describe, it, expect, vi, beforeEach } from 'vitest'

const h = vi.hoisted(() => ({
  order: [] as string[],
  count: 0,
  // Existing articles the duplicate lookup returns for the question.
  candidates: [] as { id: number; question: string; answer: string }[],
  inserted: [] as unknown[],
  forModes: [] as string[],
}))

function makeTx() {
  return {
    execute: vi.fn(async () => {
      h.order.push('lock')
    }),
    // The first select is the cap count, the second the exact-duplicate lookup.
    select: vi.fn(() => {
      const isCount = !h.order.includes('count')
      return {
        from: () => ({
          where: () => {
            const read = async () => {
              h.order.push(isCount ? 'count' : 'duplicate-lookup')
              return isCount ? [{ n: h.count }] : h.candidates
            }
            return {
              // Awaited directly: the duplicate lookup and the unlocked headroom read.
              then: (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => read().then(res, rej),
              // The cap check reads the counter row FOR UPDATE.
              for: async (mode: string) => {
                h.forModes.push(mode)
                return read()
              },
            }
          },
        }),
      }
    }),
    insert: vi.fn(() => ({
      values: (v: unknown) => ({
        returning: async () => {
          h.order.push('insert')
          h.inserted.push(v)
          return [{ id: 42 }]
        },
      }),
    })),
  }
}

vi.mock('@/lib/db/drizzle', () => ({
  getDb: () => ({ transaction: async (fn: (tx: unknown) => unknown) => fn(makeTx()) }),
}))

import { ArticleCapReachedError, articleHeadroom, assertWithinArticleCap, createArticleFromSourceWithinCap } from '@/lib/db/queries/kb-article-cap'

const input = { question: 'q', answer: 'a', embedding: [0.1, 0.2], model: 'm', sourceId: 5 }

beforeEach(() => {
  h.order.length = 0
  h.inserted.length = 0
  h.forModes.length = 0
  h.count = 0
  h.candidates = []
})

describe('createArticleFromSourceWithinCap', () => {
  it('takes the org lock, then counts, then inserts, in that order', async () => {
    h.count = 10
    await expect(createArticleFromSourceWithinCap(input, 3, 2000)).resolves.toEqual({ id: 42 })
    expect(h.order).toEqual(['lock', 'count', 'duplicate-lookup', 'insert'])
    expect(h.inserted[0]).toMatchObject({ orgId: 3, sourceId: 5, question: 'q', model: 'm' })
  })

  it('inserts when exactly one slot is left', async () => {
    h.count = 1999
    await expect(createArticleFromSourceWithinCap(input, 3, 2000)).resolves.toEqual({ id: 42 })
  })

  it('adds nothing and names the existing article when the exact text is already there', async () => {
    h.candidates = [{ id: 9, question: 'q', answer: 'a' }]
    await expect(createArticleFromSourceWithinCap(input, 3, 2000)).resolves.toEqual({ duplicateOf: 9 })
    expect(h.order).toEqual(['lock', 'count', 'duplicate-lookup'])
    expect(h.inserted).toHaveLength(0)
  })

  it('treats a different line wrapping or spacing of the same words as the same text', async () => {
    h.candidates = [{ id: 9, question: 'q', answer: 'a   \r\n' }]
    await expect(createArticleFromSourceWithinCap(input, 3, 2000)).resolves.toEqual({ duplicateOf: 9 })
  })

  it('still adds an article that shares only the question, or only the answer', async () => {
    h.candidates = [
      { id: 9, question: 'q', answer: 'a different answer' },
      { id: 10, question: 'q', answer: 'a. more' },
    ]
    await expect(createArticleFromSourceWithinCap(input, 3, 2000)).resolves.toEqual({ id: 42 })
    expect(h.inserted).toHaveLength(1)
  })

  it('writes nothing and returns null at the cap', async () => {
    h.count = 2000
    await expect(createArticleFromSourceWithinCap(input, 3, 2000)).resolves.toBeNull()
    expect(h.order).toEqual(['lock', 'count'])
    expect(h.inserted).toHaveLength(0)
  })

  it('writes nothing and returns null above the cap', async () => {
    h.count = 2500
    await expect(createArticleFromSourceWithinCap(input, 3, 2000)).resolves.toBeNull()
    expect(h.inserted).toHaveLength(0)
  })
})

describe('assertWithinArticleCap', () => {
  it('takes the org lock before counting and writes nothing', async () => {
    h.count = 5
    await expect(assertWithinArticleCap(makeTx() as never, 3, 2000)).resolves.toBeUndefined()
    expect(h.order).toEqual(['lock', 'count'])
    expect(h.inserted).toHaveLength(0)
  })

  it('allows the last free slot', async () => {
    h.count = 1999
    await expect(assertWithinArticleCap(makeTx() as never, 3, 2000)).resolves.toBeUndefined()
  })

  it.each([2000, 2001])('throws ArticleCapReachedError when the org holds %i articles', async (n) => {
    h.count = n
    await expect(assertWithinArticleCap(makeTx() as never, 3, 2000)).rejects.toBeInstanceOf(ArticleCapReachedError)
  })

  it('uses the cap it is given, not a fixed number', async () => {
    h.count = 3
    await expect(assertWithinArticleCap(makeTx() as never, 3, 3)).rejects.toBeInstanceOf(ArticleCapReachedError)
    await expect(assertWithinArticleCap(makeTx() as never, 3, 4)).resolves.toBeUndefined()
  })

  it('reads the counter row with FOR UPDATE after the lock', async () => {
    h.count = 5
    await assertWithinArticleCap(makeTx() as never, 3, 2000)
    expect(h.forModes).toEqual(['update'])
    expect(h.order).toEqual(['lock', 'count'])
  })

  it('counts the number being added against the cap', async () => {
    h.count = 8
    await expect(assertWithinArticleCap(makeTx() as never, 3, 10, 3)).rejects.toBeInstanceOf(ArticleCapReachedError)
    await expect(assertWithinArticleCap(makeTx() as never, 3, 10, 2)).resolves.toBeUndefined()
  })

  it.each([0, -1, 1.5])('rejects adding = %s', async (adding) => {
    await expect(assertWithinArticleCap(makeTx() as never, 3, 10, adding)).rejects.toBeInstanceOf(RangeError)
  })

  it('names the error so callers can recognise it', () => {
    const err = new ArticleCapReachedError()
    expect(err).toBeInstanceOf(Error)
    expect(err.name).toBe('ArticleCapReachedError')
  })
})

describe('createArticleFromSourceWithinCap error handling', () => {
  it('passes an unrelated failure from the count through instead of returning null', async () => {
    const boom = new Error('connection lost')
    vi.resetModules()
    vi.doMock('@/lib/db/drizzle', () => ({
      getDb: () => ({
        transaction: async (fn: (tx: unknown) => unknown) =>
          fn({ execute: async () => { throw boom } }),
      }),
    }))
    const { createArticleFromSourceWithinCap: create } = await import('@/lib/db/queries/kb-article-cap')
    await expect(create(input, 3, 2000)).rejects.toBe(boom)
    vi.doUnmock('@/lib/db/drizzle')
  })
})

describe('articleHeadroom', () => {
  it.each([[8, 2], [10, 0], [12, 0]])('with %i articles under a cap of 10 there is room for %i', async (n, room) => {
    h.count = n
    await expect(articleHeadroom(makeTx() as never, 3, 10)).resolves.toBe(room)
  })

  it('takes no lock and does not lock the counter row', async () => {
    h.count = 8
    await articleHeadroom(makeTx() as never, 3, 10)
    expect(h.order).toEqual(['count'])
    expect(h.forModes).toEqual([])
  })
})
