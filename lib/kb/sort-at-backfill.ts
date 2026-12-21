import { backfillArticleSortAt } from '../db/queries/kb-sort-at-backfill'
import { logger } from '../logger'

/**
 * Fills sort_at for older articles by repeating the batched backfill until a
 * batch fills nothing. Returns the total filled. Errors propagate so the
 * caller can decide when to retry.
 */
export async function runArticleSortAtBackfill(
  deps: { backfill: () => Promise<number> } = { backfill: backfillArticleSortAt },
): Promise<number> {
  let total = 0
  for (;;) {
    const filled = await deps.backfill()
    if (filled === 0) break
    total += filled
  }
  logger.info('article sort_at backfill complete', { module: 'kb-sort-at-backfill', total })
  return total
}
