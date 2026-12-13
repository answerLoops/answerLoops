import { sql, and, eq } from 'drizzle-orm'
import { getDb } from '@/lib/db/drizzle'
import { githubRepos, notionConnections } from '@/lib/db/schema'
import { enqueueKbSyncJob, type KbSyncJobKind } from '@/lib/db/queries/kb-sync-jobs'
import { logger } from '@/lib/logger'
import type { AutoSyncIntervalDays } from './auto-sync-options'

/**
 * Automatic re-sync of connected knowledge-base sources. GitHub repos with
 * auto-sync on are checked every hourly sweep: the latest commit on the branch
 * is compared with the commit the last sync recorded, and a sync is queued only
 * when they differ. An hour with no new commit costs one GitHub API call and no
 * embedding work. Notion has no commit to compare, so it keeps a day-based
 * interval. The queued jobs are ordinary sync jobs, run the same way as a push
 * or a click on Sync now.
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

interface DueGithubRepo {
  orgId: number
  repoId: number
  installationId: number
  owner: string
  repo: string
  syncedCommit: string | null
}

export async function listDueAutoSyncs(limit = MAX_PER_SWEEP): Promise<DueSource[]> {
  const [githubDue, notionDue] = await Promise.all([listDueGithubRepos(limit), listDueNotionSources(limit)])
  // Both lists are already ordered by last sync age; GitHub candidates come first because
  // the sweep checks their branch head before queueing.
  const combined: DueSource[] = [
    ...githubDue.map((r) => ({ kind: 'github_repo' as const, orgId: r.orgId, repoId: r.repoId })),
    ...notionDue,
  ]
  return combined.slice(0, limit)
}

async function listDueGithubRepos(limit = MAX_PER_SWEEP): Promise<DueGithubRepo[]> {
  const rows = (await getDb().execute(sql`
    SELECT r.org_id, r.id AS repo_id, r.installation_id, r.owner, r.repo, r.kb_synced_commit, r.last_checked_at
    FROM github_repos r
    WHERE r.kb_enabled = 1 AND r.sync_interval_days IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM kb_sync_jobs j
        WHERE j.org_id = r.org_id AND j.kind = 'github_repo' AND j.repo_id = r.id
          AND j.created_at::timestamptz > now() - make_interval(hours => ${RETRY_AFTER_HOURS})
      )
    ORDER BY coalesce(r.last_checked_at::timestamptz, 'epoch'::timestamptz) ASC
    LIMIT ${limit}
  `)) as unknown as { org_id: number; repo_id: number; installation_id: number; owner: string; repo: string; kb_synced_commit: string | null; last_checked_at: string | null }[]
  return rows.map((r) => ({
    orgId: r.org_id,
    repoId: r.repo_id,
    installationId: r.installation_id,
    owner: r.owner,
    repo: r.repo,
    syncedCommit: r.kb_synced_commit,
  }))
}

async function listDueNotionSources(limit = MAX_PER_SWEEP): Promise<DueSource[]> {
  const rows = (await getDb().execute(sql`
    SELECT c.org_id
    FROM notion_connections c
    WHERE c.kb_source_id IS NOT NULL AND c.sync_interval_days IS NOT NULL
      AND coalesce(c.kb_last_synced::timestamptz, 'epoch'::timestamptz)
          + make_interval(days => c.sync_interval_days) <= now()
      AND NOT EXISTS (
        SELECT 1 FROM kb_sync_jobs j
        WHERE j.org_id = c.org_id AND j.kind = 'notion'
          AND j.created_at::timestamptz > now() - make_interval(hours => ${RETRY_AFTER_HOURS})
      )
    ORDER BY coalesce(c.kb_last_synced::timestamptz, 'epoch'::timestamptz) ASC
    LIMIT ${limit}
  `)) as unknown as { org_id: number }[]
  return rows.map((r) => ({ kind: 'notion' as const, orgId: r.org_id, repoId: null }))
}

export type HeadCommitResolver = (source: DueGithubRepo) => Promise<string>

async function defaultHeadCommitResolver(source: DueGithubRepo): Promise<string> {
  const { getRepoHeadCommitSha } = await import('@/lib/github/app')
  return getRepoHeadCommitSha(source.installationId, source.owner, source.repo)
}

async function githubRepoNeedsSync(source: DueGithubRepo, resolveHead: HeadCommitResolver): Promise<boolean> {
  try {
    const head = await resolveHead(source)
    if (source.syncedCommit && head === source.syncedCommit) return false
    return true
  } catch (err) {
    // A transient GitHub or auth error should not block other sources; the next sweep retries.
    logger.warn('could not check GitHub repo head for auto-sync', {
      module: MOD,
      orgId: source.orgId,
      repoId: source.repoId,
      owner: source.owner,
      repo: source.repo,
      error: err,
    })
    return false
  }
}

export interface EnqueueDueAutoSyncsOptions {
  /** For tests. Defaults to asking GitHub for the repo's latest commit. */
  resolveHeadCommit?: HeadCommitResolver
}

/** Queues a sync for every source that is due. Returns how many new jobs were queued. */
export async function enqueueDueAutoSyncs(opts: EnqueueDueAutoSyncsOptions = {}): Promise<{ queued: number }> {
  const resolveHead = opts.resolveHeadCommit ?? defaultHeadCommitResolver
  const [githubReposDue, notionDue] = await Promise.all([
    listDueGithubRepos(),
    listDueNotionSources(),
  ])
  let queued = 0

  for (const source of githubReposDue) {
    try {
      await getDb().execute(sql`
        UPDATE github_repos SET last_checked_at = now()::text WHERE id = ${source.repoId} AND org_id = ${source.orgId}
      `)
      const needsSync = await githubRepoNeedsSync(source, resolveHead)
      if (!needsSync) continue
      const job = await enqueueKbSyncJob({ orgId: source.orgId, kind: 'github_repo', repoId: source.repoId })
      if (job.created) queued++
    } catch (err) {
      logger.error('could not queue automatic knowledge base sync', { module: MOD, kind: 'github_repo', orgId: source.orgId, repoId: source.repoId, error: err })
    }
  }

  for (const source of notionDue) {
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
