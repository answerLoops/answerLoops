import { eq, and, desc, sql } from 'drizzle-orm'
import { getDb } from '../drizzle'
import { githubRepos } from '../schema'
import type { GitHubRepo, RepoSyncResult } from '@/types'

function toRepo(row: typeof githubRepos.$inferSelect): GitHubRepo {
  return {
    id: row.id,
    org_id: row.orgId,
    installation_id: row.installationId,
    owner: row.owner,
    repo: row.repo,
    is_private: row.isPrivate as 0 | 1,
    monitored_events: row.monitoredEvents,
    kb_enabled: row.kbEnabled as 0 | 1,
    kb_last_synced: row.kbLastSynced ?? null,
    kb_synced_commit: row.kbSyncedCommit ?? null,
    kb_chunk_count: row.kbChunkCount,
    kb_paths: row.kbPaths ?? null,
    kb_sync_result: row.kbSyncResult ?? null,
    kb_sync_interval_days: row.syncIntervalDays ?? null,
    auto_deflect_enabled: row.autoDeflectEnabled as 0 | 1,
    added_at: row.addedAt,
  }
}

export async function getRepos(orgId: number): Promise<GitHubRepo[]> {
  const rows = await getDb()
    .select()
    .from(githubRepos)
    .where(eq(githubRepos.orgId, orgId))
    .orderBy(desc(githubRepos.addedAt))
  return rows.map(toRepo)
}

type InstallationRepo = { owner: string; repo: string; isPrivate: boolean }

/** Connect repositories in one transaction and refresh only rows this workspace owns. */
export async function addRepos(
  installationId: number,
  repos: readonly InstallationRepo[],
  orgId: number,
): Promise<number> {
  const uniqueRepos = [...new Map(repos.map((repo) => [`${repo.owner}/${repo.repo}`, repo])).values()]
  if (uniqueRepos.length === 0) return 0

  // Use a consistent lock order across concurrent installs.
  uniqueRepos.sort((a, b) => a.owner.localeCompare(b.owner) || a.repo.localeCompare(b.repo))

  return getDb().transaction(async (tx) => {
    let connected = 0
    for (let offset = 0; offset < uniqueRepos.length; offset += 500) {
      const rows = await tx.insert(githubRepos)
        .values(uniqueRepos.slice(offset, offset + 500).map(({ owner, repo, isPrivate }) => ({
          orgId, installationId, owner, repo, isPrivate: isPrivate ? 1 : 0,
        })))
        .onConflictDoUpdate({
          target: [githubRepos.owner, githubRepos.repo],
          set: { installationId, isPrivate: sql`excluded.is_private` },
          setWhere: eq(githubRepos.orgId, orgId),
        })
        .returning({ id: githubRepos.id })
      connected += rows.length
    }
    return connected
  })
}

export async function removeRepo(id: number, orgId: number): Promise<void> {
  await getDb()
    .delete(githubRepos)
    .where(and(eq(githubRepos.id, id), eq(githubRepos.orgId, orgId)))
}

export async function updateRepoSettings(
  id: number,
  orgId: number,
  settings: {
    monitoredEvents?: string
    kbEnabled?: number
    kbLastSynced?: string
    kbSyncedCommit?: string
    kbChunkCount?: number
    kbPaths?: string[]
    kbSyncResult?: RepoSyncResult
    autoDeflectEnabled?: number
  }
): Promise<void> {
  await getDb()
    .update(githubRepos)
    .set({
      ...(settings.monitoredEvents !== undefined && { monitoredEvents: settings.monitoredEvents }),
      ...(settings.kbEnabled !== undefined && { kbEnabled: settings.kbEnabled }),
      ...(settings.kbLastSynced !== undefined && { kbLastSynced: settings.kbLastSynced }),
      ...(settings.kbSyncedCommit !== undefined && { kbSyncedCommit: settings.kbSyncedCommit }),
      ...(settings.kbChunkCount !== undefined && { kbChunkCount: settings.kbChunkCount }),
      ...(settings.kbPaths !== undefined && { kbPaths: settings.kbPaths }),
      ...(settings.kbSyncResult !== undefined && { kbSyncResult: settings.kbSyncResult }),
      ...(settings.autoDeflectEnabled !== undefined && { autoDeflectEnabled: settings.autoDeflectEnabled }),
    })
    .where(and(eq(githubRepos.id, id), eq(githubRepos.orgId, orgId)))
}

export async function getRepoByOwnerAndName(
  owner: string,
  repo: string
): Promise<GitHubRepo | null> {
  const [row] = await getDb()
    .select()
    .from(githubRepos)
    .where(and(eq(githubRepos.owner, owner), eq(githubRepos.repo, repo)))
    .limit(1)
  return row ? toRepo(row) : null
}

export async function getRepoById(id: number, orgId: number): Promise<GitHubRepo | null> {
  const [row] = await getDb()
    .select()
    .from(githubRepos)
    .where(and(eq(githubRepos.id, id), eq(githubRepos.orgId, orgId)))
    .limit(1)
  return row ? toRepo(row) : null
}
