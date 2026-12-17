import { describe, it, expect, vi } from 'vitest'
import { runArticleSortAtBackfill } from '@/lib/kb/sort-at-backfill'

describe('runArticleSortAtBackfill', () => {
  it('repeats until a batch fills nothing and returns the total', async () => {
    const backfill = vi.fn()
      .mockResolvedValueOnce(2)
      .mockResolvedValueOnce(2)
      .mockResolvedValueOnce(1)
      .mockResolvedValueOnce(0)
    expect(await runArticleSortAtBackfill({ backfill })).toBe(5)
    expect(backfill).toHaveBeenCalledTimes(4)
  })

  it('returns 0 after one call when nothing needs filling', async () => {
    const backfill = vi.fn().mockResolvedValue(0)
    expect(await runArticleSortAtBackfill({ backfill })).toBe(0)
    expect(backfill).toHaveBeenCalledTimes(1)
  })

  it('lets an error from a batch reach the caller', async () => {
    const backfill = vi.fn().mockResolvedValueOnce(3).mockRejectedValueOnce(new Error('db down'))
    await expect(runArticleSortAtBackfill({ backfill })).rejects.toThrow('db down')
  })
})
