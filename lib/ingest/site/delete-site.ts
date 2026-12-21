import { sql } from 'drizzle-orm'
import { getDb } from '@/lib/db/drizzle'
import { lockArticleCounter } from '@/lib/db/queries/kb-article-cap'
import { forgetArticleReviewStateCounts } from '@/lib/db/queries/kb-list-counts-cache'

/** Articles removed per transaction, so one delete never holds the workspace's article lock for long. */
export const DELETE_BATCH_ARTICLES = 1_000
const DEFAULT_LOCK_TIMEOUT_MS = 3_000
const LOCK_NOT_AVAILABLE = '55P03'

export type SiteDeletionRequest = 'deleting' | 'not_found' | 'busy'

function isLockTimeout(err: unknown): boolean {
  for (let e = err as { code?: string; cause?: unknown } | undefined, depth = 0; e && depth < 4; depth++) {
    if (e.code === LOCK_NOT_AVAILABLE) return true
    e = e.cause as typeof e
  }
  return false
}

/**
 * Hide a site and queue its removal. One short transaction marks the site as
 * deleting, which takes it out of every list at once, and asks any running
 * import to stop. When no import is active, a job is queued so the removal
 * has something to run on. The removal itself happens in the background in
 * `deleteSiteInBatches`. If another process holds the job row for longer than
 * the lock timeout the transaction is rolled back and `busy` is returned, so
 * the request never hangs and the site is left as it was.
 */
export async function requestSiteDeletion(
  orgId: number,
  siteId: number,
  opts: { lockTimeoutMs?: number } = {},
): Promise<SiteDeletionRequest> {
  const timeout = `${Math.max(1, Math.floor(opts.lockTimeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS))}ms`
  try {
    return await getDb().transaction(async (tx): Promise<SiteDeletionRequest> => {
      await tx.execute(sql`SELECT set_config('lock_timeout', ${timeout}, true)`)
      const [site] = await tx.execute<{ host: string }>(sql`
        WITH marked AS (
          UPDATE kb_url_sites SET status = 'deleting', updated_at = now()
          WHERE id = ${siteId} AND org_id = ${orgId} AND status = 'active'
          RETURNING host
        )
        SELECT host FROM marked
        UNION ALL
        SELECT host FROM kb_url_sites WHERE id = ${siteId} AND org_id = ${orgId} AND status = 'deleting'
        LIMIT 1
      `)
      if (!site) return 'not_found'

      const stopped = await tx.execute<{ id: number; status: string }>(sql`
        UPDATE kb_sync_jobs SET
          cancel_requested = true,
          not_before = CASE WHEN status = 'queued' THEN now() ELSE not_before END
        WHERE org_id = ${orgId} AND site_id = ${siteId} AND kind = 'url_site' AND status IN ('queued', 'running')
        RETURNING id, status
      `)
      if (stopped.length === 0) {
        await tx.execute(sql`
          INSERT INTO kb_sync_jobs (org_id, kind, site_id, site_host, cancel_requested)
          VALUES (${orgId}, 'url_site', ${siteId}, ${site.host}, true)
          ON CONFLICT DO NOTHING
        `)
      }
      for (const job of stopped) {
        if (job.status === 'queued') await tx.execute(sql`SELECT pg_notify('kb_sync_job_queued', ${String(job.id)})`)
      }
      return 'deleting'
    })
  } catch (err) {
    if (isLockTimeout(err)) return 'busy'
    throw err
  }
}

/**
 * Remove a site that is marked as deleting, a bounded amount at a time. Its
 * articles go first, `batchSize` per transaction. Once none are left the
 * sources go, then the site row, which removes its pages, batches and jobs.
 * Sources are found through the site's own page records, never by address
 * prefix, so a single-page import the site adopted is removed with it and a
 * source that only shares the address is not. The usage ledger and import log
 * are not touched. Returns `done: false` when the deadline arrived first; the
 * next call carries on from what is left.
 */
export async function deleteSiteInBatches(
  orgId: number,
  siteId: number,
  opts: { deadline: number; batchSize?: number },
): Promise<{ done: boolean; articlesDeleted: number }> {
  const batchSize = opts.batchSize ?? DELETE_BATCH_ARTICLES
  const db = getDb()
  const [site] = await db.execute<{ status: string }>(sql`
    SELECT status FROM kb_url_sites WHERE id = ${siteId} AND org_id = ${orgId}
  `)
  if (!site) return { done: true, articlesDeleted: 0 }
  if (site.status !== 'deleting') return { done: false, articlesDeleted: 0 }

  let articlesDeleted = 0
  try {
    while (Date.now() < opts.deadline) {
      const removed = await db.transaction(async (tx) => {
        await lockArticleCounter(tx, orgId)
        const rows = await tx.execute<{ id: number }>(sql`
          DELETE FROM kb_articles WHERE id IN (
            SELECT id FROM kb_articles
            WHERE org_id = ${orgId} AND source_id IN (
              SELECT source_id FROM kb_url_pages
              WHERE site_id = ${siteId} AND org_id = ${orgId} AND source_id IS NOT NULL
            )
            LIMIT ${batchSize}
          )
          RETURNING id
        `)
        return rows.length
      })
      articlesDeleted += removed
      if (removed > 0) continue

      await db.transaction(async (tx) => {
        await lockArticleCounter(tx, orgId)
        await tx.execute(sql`
          DELETE FROM kb_sources WHERE org_id = ${orgId} AND id IN (
            SELECT source_id FROM kb_url_pages
            WHERE site_id = ${siteId} AND org_id = ${orgId} AND source_id IS NOT NULL
          )
        `)
        await tx.execute(sql`
          DELETE FROM kb_url_sites WHERE id = ${siteId} AND org_id = ${orgId} AND status = 'deleting'
        `)
      })
      return { done: true, articlesDeleted }
    }
    return { done: false, articlesDeleted }
  } finally {
    if (articlesDeleted > 0) forgetArticleReviewStateCounts(orgId)
  }
}
