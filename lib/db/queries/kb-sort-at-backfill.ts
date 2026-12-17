import { sql } from 'drizzle-orm'
import { getDb } from '../drizzle'

/**
 * Fills sort_at for articles written before it existed. Each call updates one
 * batch in its own transaction and returns how many rows it filled, so callers
 * repeat until it returns 0. Each row gets the value the trigger gives every
 * row written after migration 0114 (kb_article_sort_at: updated_at when it is
 * a readable timestamp, otherwise created_at, otherwise 1970-01-01), which
 * never raises and never returns NULL, so every row leaves the pending set and
 * the loop ends. Setting sort_at does not touch updated_at, so the column's
 * trigger does not run again.
 */
export async function backfillArticleSortAt(batchSize = 5_000): Promise<number> {
  return getDb().transaction(async (tx) => {
    const rows = await tx.execute(sql`
      UPDATE kb_articles SET sort_at = kb_article_sort_at(updated_at, created_at)
      WHERE id IN (SELECT id FROM kb_articles WHERE sort_at IS NULL ORDER BY id LIMIT ${batchSize})
      RETURNING id`)
    return rows.length
  })
}
