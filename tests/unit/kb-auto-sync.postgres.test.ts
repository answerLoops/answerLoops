import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { enqueueDueAutoSyncs, listDueAutoSyncs, setNotionSyncInterval, setRepoSyncInterval } from '@/lib/kb/auto-sync'

// Which sources are due for an automatic sync is decided in SQL, so it is
// checked against real PostgreSQL. The tables are cut down to the columns the
// queries touch; the migration under test (0108) is applied to them as written.

const state = vi.hoisted(() => ({ getDb: vi.fn() }))
vi.mock('@/lib/db/drizzle', () => state)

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
      kb_enabled int not null default 0, kb_last_synced text
    )`
    await client`CREATE TABLE notion_connections (
      id serial primary key, org_id int not null unique, kb_source_id int, kb_last_synced text
    )`
    await client`CREATE TABLE kb_sync_jobs (
      id serial primary key, org_id int not null, kind text not null, repo_id int,
      status text not null default 'queued', created_at text not null default now()::text,
      finished_at text, not_before timestamptz, reprocess_only boolean not null default false,
      rerun_requested boolean not null default false
    )`
    await client`CREATE UNIQUE INDEX kb_sync_jobs_one_active ON kb_sync_jobs (org_id, kind, COALESCE(repo_id, 0))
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

  describe('which sources are due', () => {
    beforeEach(async () => {
      await client`TRUNCATE github_repos, notion_connections, kb_sync_jobs RESTART IDENTITY`
    })

    async function repo(over: { org?: number; days?: number | null; synced?: string | null; enabled?: number } = {}) {
      const [row] = await client<{ id: number }[]>`
        INSERT INTO github_repos (org_id, owner, repo, kb_enabled, kb_last_synced, sync_interval_days)
        VALUES (${over.org ?? 1}, 'o', ${'r' + Math.random()}, ${over.enabled ?? 1}, ${over.synced === undefined ? ago(10 * DAY) : over.synced}, ${over.days === undefined ? 5 : over.days})
        RETURNING id`
      return row.id
    }

    it('is due once the last sync is at least the interval old, and not before', async () => {
      const old = await repo({ days: 5, synced: ago(5 * DAY + 60_000) })
      await repo({ days: 5, synced: ago(4 * DAY) })
      expect((await listDueAutoSyncs()).map((d) => d.repoId)).toEqual([old])
    })

    it('honours each source\'s own interval (5, 10 and 30 days)', async () => {
      const a = await repo({ days: 5, synced: ago(6 * DAY) })
      await repo({ days: 10, synced: ago(6 * DAY) })
      const c = await repo({ days: 10, synced: ago(11 * DAY) })
      await repo({ days: 30, synced: ago(29 * DAY) })
      const e = await repo({ days: 30, synced: ago(31 * DAY) })
      expect((await listDueAutoSyncs()).map((d) => d.repoId).sort()).toEqual([a, c, e].sort())
    })

    it('never queues a source with automatic sync off or a repo without a knowledge base', async () => {
      await repo({ days: null, synced: ago(90 * DAY) })
      await repo({ days: 5, synced: ago(90 * DAY), enabled: 0 })
      expect(await listDueAutoSyncs()).toEqual([])
    })

    it('treats a source that never synced as due now', async () => {
      const id = await repo({ days: 30, synced: null })
      expect((await listDueAutoSyncs()).map((d) => d.repoId)).toEqual([id])
    })

    it('leaves a source alone for six hours after a job was queued for it, so one that keeps failing is not retried every hour', async () => {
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

    it('returns the longest-overdue first and no more than the limit', async () => {
      const mild = await repo({ days: 5, synced: ago(6 * DAY) })
      const worst = await repo({ days: 5, synced: ago(60 * DAY) })
      const middle = await repo({ days: 5, synced: ago(20 * DAY) })
      expect((await listDueAutoSyncs()).map((d) => d.repoId)).toEqual([worst, middle, mild])
      expect((await listDueAutoSyncs(2)).map((d) => d.repoId)).toEqual([worst, middle])
    })

    it('queues one job per due source, and a second sweep queues nothing new', async () => {
      const a = await repo({ days: 5, synced: ago(8 * DAY) })
      await repo({ days: 5, synced: ago(1 * DAY) })
      await client`INSERT INTO notion_connections (org_id, kb_source_id, kb_last_synced, sync_interval_days) VALUES (3, 7, ${ago(9 * DAY)}, 5)`

      expect(await enqueueDueAutoSyncs()).toEqual({ queued: 2 })
      const jobs = await client<{ kind: string; repo_id: number | null; status: string }[]>`
        SELECT kind, repo_id, status FROM kb_sync_jobs ORDER BY id`
      // Most overdue first: the Notion workspace (4 days past due) before the repo (3).
      expect(jobs).toEqual([
        { kind: 'notion', repo_id: null, status: 'queued' },
        { kind: 'github_repo', repo_id: a, status: 'queued' },
      ])
      expect(await enqueueDueAutoSyncs()).toEqual({ queued: 0 })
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
