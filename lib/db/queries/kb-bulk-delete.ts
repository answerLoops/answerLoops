import { sql } from 'drizzle-orm'
import { getDb } from '../drizzle'
import { forgetArticleReviewStateCounts } from './kb-list-counts-cache'
import { lockArticleCounter } from './kb-article-cap'

export type KbBulkDeleteKind = 'article' | 'source'

/**
 * Deletes the given articles or sources in one statement and returns how many
 * rows went. Ids are matched under `orgId`, so an id from another workspace is
 * skipped rather than deleted.
 *
 * Related rows follow the same foreign keys as a single delete: a source takes
 * its articles with it, and an article takes its usage and event rows. The
 * workspace's article lock is taken first, in the same order every other
 * article write uses (see lockArticleCounter).
 */
export async function bulkDeleteKb(orgId: number, kind: KbBulkDeleteKind, ids: number[]): Promise<number> {
  const unique = [...new Set(ids.filter((id) => Number.isInteger(id)))]
  if (unique.length === 0) return 0

  const idList = sql`ARRAY[${sql.join(unique.map((id) => sql`${id}`), sql`, `)}]::int[]`
  const rows = await getDb().transaction(async (tx) => {
    await lockArticleCounter(tx, orgId)
    return tx.execute(
      kind === 'article'
        ? sql`DELETE FROM kb_articles WHERE org_id = ${orgId} AND id = ANY(${idList}) RETURNING id`
        : sql`DELETE FROM kb_sources WHERE org_id = ${orgId} AND id = ANY(${idList}) RETURNING id`
    )
  })
  const deleted = (rows as unknown as unknown[]).length
  // Deleting sources removes their articles with them, so both kinds change the counts.
  if (deleted > 0) forgetArticleReviewStateCounts(orgId)
  return deleted
}
