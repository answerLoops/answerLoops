import { sql, and, eq } from 'drizzle-orm'
import { getDb } from '@/lib/db/drizzle'
import { githubRepos, notionConnections } from '@/lib/db/schema'
import { enqueueKbSyncJob, type KbSyncJobKind } from '@/lib/db/queries/kb-sync-jobs'
import { logger } from '@/lib/logger'
import type { AutoSyncIntervalDays } from './auto-sync-options'

/**
 * Automatic re-sync of connected knowledge-base sources. Each source has an
 * interval in days (or none). The bot's hourly sweep asks the app to queue every
 * source whose last sync is at least that old; the queued jobs are ordinary
 * sync jobs, run the same way as a push or a click on Sync now. A sync only
 * re-embeds files that changed, so a run on unchanged docs costs a tree fetch.
 */

const MOD = 'kb/auto-sync'
/** A source that already had a job this recently is left alone, so one that keeps failing is not queued every hour. */
const RETRY_AFTER_HOURS = 6
/** Most sources queued per sweep; the rest are picked up by the next hourly sweep. */
const MAX_PER_SWEEP = 20

export interface DueSource {
  kind: KbSyncJobKind
  orgId: number
  repoId: number | null
}

export async function listDueAutoSyncs(limit = MAX_PER_SWEEP): Promise<DueSource[]> {
  const rows = (await getDb().execute(sql`
    SELECT kind, org_id, repo_id FROM (
      SELECT 'github_repo' AS kind, r.org_id, r.id AS repo_id,
        coalesce(r.kb_last_synced::timestamptz, 'epoch'::timestamptz)
          + make_interval(days => r.sync_interval_days) AS due_at
      FROM github_repos r
      WHERE r.kb_enabled = 1 AND r.sync_interval_days IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM kb_sync_jobs j
          WHERE j.org_id = r.org_id AND j.kind = 'github_repo' AND j.repo_id = r.id
            AND j.created_at::timestamptz > now() - make_interval(hours => ${RETRY_AFTER_HOURS})
        )
      UNION ALL
      SELECT 'notion' AS kind, c.org_id, NULL::int AS repo_id,
        coalesce(c.kb_last_synced::timestamptz, 'epoch'::timestamptz)
          + make_interval(days => c.sync_interval_days) AS due_at
      FROM notion_connections c
      WHERE c.kb_source_id IS NOT NULL AND c.sync_interval_days IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM kb_sync_jobs j
          WHERE j.org_id = c.org_id AND j.kind = 'notion'
            AND j.created_at::timestamptz > now() - make_interval(hours => ${RETRY_AFTER_HOURS})
        )
    ) due
    WHERE due_at <= now()
    ORDER BY due_at ASC
    LIMIT ${limit}
  `)) as unknown as { kind: KbSyncJobKind; org_id: number; repo_id: number | null }[]
  return rows.map((r) => ({ kind: r.kind, orgId: r.org_id, repoId: r.repo_id }))
}

/** Queues a sync for every source that is due. Returns how many new jobs were queued. */
export async function enqueueDueAutoSyncs(): Promise<{ queued: number }> {
  const due = await listDueAutoSyncs()
  let queued = 0
  for (const source of due) {
    try {
      const job = await enqueueKbSyncJob({ orgId: source.orgId, kind: source.kind, repoId: source.repoId })
      if (job.created) queued++
    } catch (err) {
      // One workspace failing must not block the rest; the next sweep retries it.
      logger.error('could not queue automatic knowledge base sync', { module: MOD, ...source, error: err })
    }
  }
  if (queued > 0) logger.info('queued automatic knowledge base syncs', { module: MOD, queued })
  return { queued }
}

/** Sets (or turns off, with null) a repo's automatic sync. Only matches a repo owned by `orgId`. */
export async function setRepoSyncInterval(orgId: number, repoId: number, days: AutoSyncIntervalDays | null): Promise<boolean> {
  const rows = await getDb()
    .update(githubRepos)
    .set({ syncIntervalDays: days })
    .where(and(eq(githubRepos.id, repoId), eq(githubRepos.orgId, orgId)))
    .returning({ id: githubRepos.id })
  return rows.length > 0
}

/** Sets (or turns off, with null) the workspace's Notion automatic sync. */
export async function setNotionSyncInterval(orgId: number, days: AutoSyncIntervalDays | null): Promise<boolean> {
  const rows = await getDb()
    .update(notionConnections)
    .set({ syncIntervalDays: days })
    .where(eq(notionConnections.orgId, orgId))
    .returning({ id: notionConnections.id })
  return rows.length > 0
}
