import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { enqueueDueAutoSyncs, listDueAutoSyncs, setNotionSyncInterval, setRepoSyncInterval } from '@/lib/kb/auto-sync'

// Which sources are due for an automatic sync is decided in SQL, so it is
// checked against real PostgreSQL. The tables are cut down to the columns the
// queries touch; the migration under test (0108) is applied to them as written.

const state = vi.hoisted(() => ({ getDb: vi.fn(), enqueueFails: false }))
vi.mock('@/lib/db/drizzle', () => state)
// The real queue, which a test can make fail.
vi.mock('@/lib/db/queries/kb-sync-jobs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/db/queries/kb-sync-jobs')>()
  return {
    ...actual,
    enqueueKbSyncJob: async (...args: Parameters<typeof actual.enqueueKbSyncJob>) => {
      if (state.enqueueFails) throw new Error('connection reset')
      return actual.enqueueKbSyncJob(...args)
    },
  }
})

const url = process.env.TEST_ACTIVITY_DATABASE_URL
const schema = `autosync_${randomUUID().replaceAll('-', '')}`
const DAY = 24 * 60 * 60 * 1000
const ago = (ms: number) => new Date(Date.now() - ms).toISOString()

describe.skipIf(!url)('automatic knowledge base sync on PostgreSQL', () => {
  let admin: postgres.Sql
  let client: postgres.Sql

  beforeAll(async () => {
    admin = postgres(url!, { max: 1, onnotice: () => {} })
    await admin`CREATE SCHEMA ${admin(schema)}`
    client = postgres(url!, {
      max: 2,
      prepare: false,
      onnotice: () => {},
      connection: { search_path: `${schema},pg_catalog`, lock_timeout: 5_000, statement_timeout: 8_000 },
    })
    state.getDb.mockReturnValue(drizzle(client))
    // The tables as they were before the migration: no sync_interval_days.
    await client`CREATE TABLE github_repos (
      id serial primary key, org_id int not null, owner text, repo text,
      kb_enabled int not null default 0, kb_last_synced text, kb_synced_commit text, installation_id int
    )`
    await client`CREATE TABLE notion_connections (
      id serial primary key, org_id int not null unique, kb_source_id int, kb_last_synced text
    )`
    await client`CREATE TABLE kb_url_sites (
      id serial primary key, org_id int not null, host text not null, status text not null
    )`
    await client`CREATE TABLE kb_sync_jobs (
      id serial primary key, org_id int not null, kind text not null, repo_id int, site_id int, site_host text,
      status text not null default 'queued', created_at text not null default now()::text,
      finished_at text, queued_at timestamptz not null default now(), not_before timestamptz, reprocess_only boolean not null default false,
      rerun_requested boolean not null default false
    )`
    await client`CREATE UNIQUE INDEX kb_sync_jobs_one_active ON kb_sync_jobs (org_id, kind, COALESCE(repo_id, 0), COALESCE(site_id, 0))
      WHERE status IN ('queued', 'running')`
  })

  afterAll(async () => {
    await client?.end()
    if (admin) {
      await admin`DROP SCHEMA IF EXISTS ${admin(schema)} CASCADE`
      await admin.end()
    }
  })

  describe('migration 0108', () => {
    const sqlFile = () => readFile('drizzle/0108_kb_auto_sync.sql', 'utf8')

    it('leaves existing rows off, defaults new ones to 5 days, and can be applied twice', async () => {
      await client`INSERT INTO github_repos (org_id, owner, repo, kb_enabled) VALUES (1, 'a', 'before', 1)`
      await client`INSERT INTO notion_connections (org_id, kb_source_id) VALUES (1, 1)`
      const migration = await sqlFile()
      await client.unsafe(migration)
      await client.unsafe(migration)
      await client`INSERT INTO github_repos (org_id, owner, repo, kb_enabled) VALUES (2, 'a', 'after', 1)`
      await client`INSERT INTO notion_connections (org_id, kb_source_id) VALUES (2, 1)`

      const repos = await client<{ repo: string; days: number | null }[]>`SELECT repo, sync_interval_days AS days FROM github_repos ORDER BY id`
      expect(repos).toEqual([{ repo: 'before', days: null }, { repo: 'after', days: 5 }])
      const notion = await client<{ org_id: number; days: number | null }[]>`SELECT org_id, sync_interval_days AS days FROM notion_connections ORDER BY id`
      expect(notion).toEqual([{ org_id: 1, days: null }, { org_id: 2, days: 5 }])
    })

    it('refuses an interval that is not 5, 10 or 30 days', async () => {
      await expect(client`INSERT INTO github_repos (org_id, owner, repo, sync_interval_days) VALUES (9, 'a', 'bad', 7)`).rejects.toThrow()
      await expect(client`UPDATE notion_connections SET sync_interval_days = 1 WHERE org_id = 1`).rejects.toThrow()
      await client`INSERT INTO github_repos (org_id, owner, repo, sync_interval_days) VALUES (9, 'a', 'ok-off', NULL)`
      await client`INSERT INTO github_repos (org_id, owner, repo, sync_interval_days) VALUES (9, 'a', 'ok-30', 30)`
    })
  })

  describe('migration 0110', () => {
    const sqlFile = () => readFile('drizzle/0110_kb_auto_sync_last_checked.sql', 'utf8')

    it('adds last_checked_at and last_checked_commit idempotently', async () => {
      const migration = await sqlFile()
      await client.unsafe(migration)
      await client.unsafe(migration)
      const cols = await client<{ column_name: string }[]>`
        SELECT column_name FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = 'github_repos'
          AND column_name IN ('last_checked_at', 'last_checked_commit')
        ORDER BY column_name`
      expect(cols.map((c) => c.column_name)).toEqual(['last_checked_at', 'last_checked_commit'])
    })
  })

  describe('which sources are due', () => {
    beforeEach(async () => {
      await client`TRUNCATE github_repos, notion_connections, kb_sync_jobs RESTART IDENTITY`
    })

    async function repo(over: {
      org?: number
      days?: number | null
      synced?: string | null
      enabled?: number
      commit?: string | null
      checkedAt?: string | null
      checkedCommit?: string | null
    } = {}) {
      const [row] = await client<{ id: number }[]>`
        INSERT INTO github_repos (
          org_id, owner, repo, kb_enabled, kb_last_synced, sync_interval_days,
          kb_synced_commit, last_checked_at, last_checked_commit, installation_id
        )
        VALUES (
          ${over.org ?? 1}, 'o', ${'r' + Math.random()}, ${over.enabled ?? 1},
          ${over.synced === undefined ? ago(10 * DAY) : over.synced},
          ${over.days === undefined ? 5 : over.days},
          ${over.commit === undefined ? 'oldsha' : over.commit},
          ${over.checkedAt ?? null},
          ${over.checkedCommit ?? null},
          1
        )
        RETURNING id`
      return row.id
    }

    it('lists GitHub repos with auto-sync on as commit-check candidates, regardless of interval age', async () => {
      const recent = await repo({ days: 5, synced: ago(1 * DAY), commit: 'oldsha' })
      const old = await repo({ days: 30, synced: ago(2 * DAY), commit: 'oldsha' })
      expect((await listDueAutoSyncs()).map((d) => d.repoId).sort()).toEqual([recent, old].sort())
    })

    it('never queues a GitHub source with automatic sync off or without a knowledge base', async () => {
      await repo({ days: null, synced: ago(90 * DAY) })
      await repo({ days: 5, synced: ago(90 * DAY), enabled: 0 })
      expect(await listDueAutoSyncs()).toEqual([])
    })

    it('leaves a GitHub source alone for six hours after a job was queued for it, so one that keeps failing is not retried every hour', async () => {
      const recent = await repo({ days: 5, synced: ago(20 * DAY) })
      const later = await repo({ days: 5, synced: ago(20 * DAY) })
      await client`INSERT INTO kb_sync_jobs (org_id, kind, repo_id, status, created_at) VALUES (1, 'github_repo', ${recent}, 'failed', ${ago(60 * 60 * 1000)})`
      await client`INSERT INTO kb_sync_jobs (org_id, kind, repo_id, status, created_at) VALUES (1, 'github_repo', ${later}, 'failed', ${ago(7 * 60 * 60 * 1000)})`
      expect((await listDueAutoSyncs()).map((d) => d.repoId)).toEqual([later])
    })

    it('lists the notion workspace only once it has synced, and when due', async () => {
      await client`INSERT INTO notion_connections (org_id, kb_source_id, kb_last_synced, sync_interval_days) VALUES (1, NULL, NULL, 5)`
      await client`INSERT INTO notion_connections (org_id, kb_source_id, kb_last_synced, sync_interval_days) VALUES (2, 7, ${ago(2 * DAY)}, 5)`
      await client`INSERT INTO notion_connections (org_id, kb_source_id, kb_last_synced, sync_interval_days) VALUES (3, 7, ${ago(9 * DAY)}, 5)`
      await client`INSERT INTO notion_connections (org_id, kb_source_id, kb_last_synced, sync_interval_days) VALUES (4, 7, ${ago(90 * DAY)}, NULL)`
      expect(await listDueAutoSyncs()).toEqual([{ kind: 'notion', orgId: 3, repoId: null }])
    })

    it('waits out the interval after a notion sync that kept the live articles and left kb_last_synced alone', async () => {
      // Such a sync succeeds without moving kb_last_synced; it must not be
      // queued again on the next hourly sweep.
      await client`INSERT INTO notion_connections (org_id, kb_source_id, kb_last_synced, sync_interval_days) VALUES (1, 7, ${ago(20 * DAY)}, 5)`
      await client`INSERT INTO kb_sync_jobs (org_id, kind, status, created_at) VALUES (1, 'notion', 'succeeded', ${ago(60 * 60 * 1000)})`
      expect(await listDueAutoSyncs()).toEqual([])
      expect(await enqueueDueAutoSyncs({ resolveHeadCommit: async () => 'same' })).toEqual({ queued: 0 })

      // Once the interval has passed since that run, it is due again.
      await client`UPDATE kb_sync_jobs SET created_at = ${ago(6 * DAY)} WHERE org_id = 1`
      expect(await listDueAutoSyncs()).toEqual([{ kind: 'notion', orgId: 1, repoId: null }])
    })

    it('a new commit whose sync could not be queued is still new to the next sweep', async () => {
      const checkedAt = ago(1 * DAY)
      const id = await repo({ days: 5, synced: ago(1 * DAY), commit: 'v1', checkedCommit: 'v1', checkedAt })
      state.enqueueFails = true
      try {
        expect(await enqueueDueAutoSyncs({ resolveHeadCommit: async () => 'v2' })).toEqual({ queued: 0 })
      } finally {
        state.enqueueFails = false
      }
      const [row] = await client<{ last_checked_commit: string | null; last_checked_at: string | null }[]>`
        SELECT last_checked_commit, last_checked_at FROM github_repos WHERE id = ${id}`
      // Neither the check time nor the commit moved, so the commit is not taken as handled.
      expect(row.last_checked_at).toBe(checkedAt)
      expect(row.last_checked_commit).toBe('v1')
      expect(await enqueueDueAutoSyncs({ resolveHeadCommit: async () => 'v2' })).toEqual({ queued: 1 })
      expect((await client`SELECT last_checked_commit FROM github_repos WHERE id = ${id}`)[0].last_checked_commit).toBe('v2')
    })

    it('keeps the checked commit when the head cannot be read', async () => {
      const id = await repo({ days: 5, synced: ago(1 * DAY), commit: 'v1', checkedCommit: 'v1' })
      await enqueueDueAutoSyncs({ resolveHeadCommit: async () => { throw new Error('boom') } })
      expect((await client`SELECT last_checked_commit FROM github_repos WHERE id = ${id}`)[0].last_checked_commit).toBe('v1')
    })

    it('queues a GitHub sync when the branch head moves, on interval fallback, or skips an already-checked head', async () => {
      const unchangedRecent = await repo({ days: 5, synced: ago(2 * DAY), commit: 'same' })
      const moved = await repo({ days: 5, synced: ago(2 * DAY), commit: 'old' })
      const intervalFallback = await repo({ days: 5, synced: ago(8 * DAY), commit: 'same' })
      const partialAlreadyChecked = await repo({ days: 5, synced: ago(2 * DAY), commit: 'older', checkedCommit: 'head-partial' })
      const neverSynced = await repo({ days: 5, synced: null, commit: null })

      const heads = new Map<number, string>([
        [unchangedRecent, 'same'],
        [moved, 'new'],
        [intervalFallback, 'same'],
        [partialAlreadyChecked, 'head-partial'],
        [neverSynced, 'new'],
      ])
      expect(await enqueueDueAutoSyncs({ resolveHeadCommit: async (s) => heads.get(s.repoId)! })).toEqual({ queued: 3 })

      const jobs = await client<{ kind: string; repo_id: number | null; status: string }[]>`
        SELECT kind, repo_id, status FROM kb_sync_jobs ORDER BY id`
      expect(jobs).toEqual([
        { kind: 'github_repo', repo_id: moved, status: 'queued' },
        { kind: 'github_repo', repo_id: intervalFallback, status: 'queued' },
        { kind: 'github_repo', repo_id: neverSynced, status: 'queued' },
      ])

      // Running a second sweep while those jobs are queued queues nothing new,
      // and last_checked_commit was recorded on checked repos.
      expect(await enqueueDueAutoSyncs({ resolveHeadCommit: async (s) => heads.get(s.repoId)! })).toEqual({ queued: 0 })
      const checked = await client<{ id: number; last_checked_commit: string | null }[]>`
        SELECT id, last_checked_commit FROM github_repos ORDER BY id`
      expect(checked.find((r) => r.id === moved)?.last_checked_commit).toBe('new')
    })

    it('does not block hourly commit checks after a recent succeeded job, while blocking failed/queued/running jobs', async () => {
      const afterSucceeded = await repo({ days: 5, synced: ago(1 * DAY), commit: 'v1' })
      const afterFailed = await repo({ days: 5, synced: ago(1 * DAY), commit: 'v1' })
      const whileRunning = await repo({ days: 5, synced: ago(1 * DAY), commit: 'v1' })
      await client`INSERT INTO kb_sync_jobs (org_id, kind, repo_id, status, created_at) VALUES (1, 'github_repo', ${afterSucceeded}, 'succeeded', ${ago(10 * 60 * 1000)})`
      await client`INSERT INTO kb_sync_jobs (org_id, kind, repo_id, status, created_at) VALUES (1, 'github_repo', ${afterFailed}, 'failed', ${ago(10 * 60 * 1000)})`
      await client`INSERT INTO kb_sync_jobs (org_id, kind, repo_id, status, created_at) VALUES (1, 'github_repo', ${whileRunning}, 'running', ${ago(10 * 60 * 1000)})`

      expect((await listDueAutoSyncs()).map((d) => d.repoId)).toEqual([afterSucceeded])
      expect(await enqueueDueAutoSyncs({ resolveHeadCommit: async () => 'v2' })).toEqual({ queued: 1 })
    })

    it('falls back to intervalDue when the head check throws', async () => {
      const recent = await repo({ days: 5, synced: ago(1 * DAY), commit: 'old' })
      const overdue = await repo({ days: 5, synced: ago(8 * DAY), commit: 'old' })
      expect(await enqueueDueAutoSyncs({ resolveHeadCommit: async () => { throw new Error('boom') } })).toEqual({ queued: 1 })
      const jobs = await client<{ kind: string; repo_id: number | null; status: string }[]>`
        SELECT kind, repo_id, status FROM kb_sync_jobs ORDER BY id`
      expect(jobs).toEqual([{ kind: 'github_repo', repo_id: overdue, status: 'queued' }])
      expect(recent).not.toBe(overdue)
    })

    it('waits out the interval after an early-return succeeded sync whose kb_last_synced did not move', async () => {
      const earlyReturn = await repo({ days: 5, synced: ago(20 * DAY), commit: 'v1', checkedCommit: 'v2' })
      await client`INSERT INTO kb_sync_jobs (org_id, kind, repo_id, status, created_at) VALUES (1, 'github_repo', ${earlyReturn}, 'succeeded', ${ago(60 * 60 * 1000)})`

      // Same head and recent queued job: must not loop every hour.
      expect(await enqueueDueAutoSyncs({ resolveHeadCommit: async () => 'v2' })).toEqual({ queued: 0 })
      // Once a newer commit arrives, it still syncs immediately.
      expect(await enqueueDueAutoSyncs({ resolveHeadCommit: async () => 'v3' })).toEqual({ queued: 1 })
    })

    it('retries a failed sync on the same checked commit once the six-hour back-off passes', async () => {
      const failedNewHead = await repo({ days: 5, synced: ago(1 * DAY), commit: 'v1', checkedCommit: 'v2' })
      await client`INSERT INTO kb_sync_jobs (org_id, kind, repo_id, status, created_at) VALUES (1, 'github_repo', ${failedNewHead}, 'failed', ${ago(7 * 60 * 60 * 1000)})`

      expect(await enqueueDueAutoSyncs({ resolveHeadCommit: async () => 'v2' })).toEqual({ queued: 1 })
      const jobs = await client<{ repo_id: number | null; status: string }[]>`
        SELECT repo_id, status FROM kb_sync_jobs WHERE status = 'queued'`
      expect(jobs).toEqual([{ repo_id: failedNewHead, status: 'queued' }])
    })

    it('queues one job per due Notion source, and a second sweep queues nothing new', async () => {
      await repo({ days: 5, synced: ago(1 * DAY), commit: 'same' })
      await client`INSERT INTO notion_connections (org_id, kb_source_id, kb_last_synced, sync_interval_days) VALUES (3, 7, ${ago(9 * DAY)}, 5)`

      expect(await enqueueDueAutoSyncs({ resolveHeadCommit: async () => 'same' })).toEqual({ queued: 1 })
      const jobs = await client<{ kind: string; repo_id: number | null; status: string }[]>`
        SELECT kind, repo_id, status FROM kb_sync_jobs ORDER BY id`
      expect(jobs).toEqual([{ kind: 'notion', repo_id: null, status: 'queued' }])
      expect(await enqueueDueAutoSyncs({ resolveHeadCommit: async () => 'same' })).toEqual({ queued: 0 })
    })
  })

  describe('changing the interval', () => {
    beforeEach(async () => {
      await client`TRUNCATE github_repos, notion_connections RESTART IDENTITY`
    })

    it('sets and clears a repo\'s interval, only for the org that owns it', async () => {
      const [row] = await client<{ id: number }[]>`INSERT INTO github_repos (org_id, owner, repo, kb_enabled) VALUES (1, 'o', 'r', 1) RETURNING id`
      expect(await setRepoSyncInterval(2, row.id, 30)).toBe(false)
      expect(await setRepoSyncInterval(1, row.id, 30)).toBe(true)
      expect((await client`SELECT sync_interval_days AS d FROM github_repos`)[0].d).toBe(30)
      expect(await setRepoSyncInterval(1, row.id, null)).toBe(true)
      expect((await client`SELECT sync_interval_days AS d FROM github_repos`)[0].d).toBeNull()
    })

    it('sets the notion interval for that org only, and reports when there is no connection', async () => {
      await client`INSERT INTO notion_connections (org_id, kb_source_id) VALUES (1, 1)`
      expect(await setNotionSyncInterval(2, 10)).toBe(false)
      expect(await setNotionSyncInterval(1, 10)).toBe(true)
      expect((await client`SELECT sync_interval_days AS d FROM notion_connections`)[0].d).toBe(10)
    })
  })
})
