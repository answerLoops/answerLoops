import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { getTableColumns } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { aiAssessments, kbCanaryQuestions, kbCanaryResults, kbCanaryRuns, orgs } from '@/lib/db/schema'
import { MAX_CANARIES_PER_ORG } from '@/lib/kb/canary'

/**
 * Canary questions, runs and results (drizzle/0102) against a real
 * PostgreSQL: every query stays inside its workspace, the per-workspace cap
 * holds under concurrent requests, only one run per workspace is ever
 * 'running' (and an abandoned one is reclaimed), and old runs and deleted
 * canaries take their results with them.
 *
 * Drift alerts and the review hold (drizzle/0103): the drift_state backfill,
 * applyCanaryDrift claiming each alert once, updateCanary re-arming a canary,
 * and canaryHoldActive only holding for a current failure in its own workspace.
 */

const h = vi.hoisted(() => ({ getDb: vi.fn() }))
vi.mock('@/lib/db/drizzle', () => ({ getDb: h.getDb }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))

const migrationName = '0102_kb_canary_questions.sql'
const migrationSql = fs.readFileSync(path.resolve('drizzle', migrationName), 'utf8')
const alertsMigrationName = '0103_kb_canary_alerts.sql'
const alertsMigrationSql = fs.readFileSync(path.resolve('drizzle', alertsMigrationName), 'utf8')
// 0105 adds the daily email's "drift reported" marker and run id to kb_canary_questions.
const digestMigrationSql = fs.readFileSync(path.resolve('drizzle', '0105_daily_digest_runs.sql'), 'utf8')
const statements = (sql: string) => sql.split('--> statement-breakpoint').filter((part) => part.trim())
const url = process.env.TEST_ACTIVITY_DATABASE_URL
const schema = `kb_canaries_${randomUUID().replaceAll('-', '')}`

/** Column names a CREATE TABLE statement in the migration declares. */
function migrationColumns(table: string): string[] {
  const start = migrationSql.indexOf(`CREATE TABLE IF NOT EXISTS ${table} (`)
  expect(start, `${table} is created by the migration`).toBeGreaterThan(-1)
  const body = migrationSql.slice(migrationSql.indexOf('(', start) + 1, migrationSql.indexOf('\n);', start))
  return body
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => /^[a-z_]+ [A-Z]/.test(line))
    .map((line) => line.split(' ')[0])
}

/** Column names a later migration adds to a table with ALTER TABLE ... ADD COLUMN. */
function addedColumns(table: string, sql = alertsMigrationSql): string[] {
  const re = new RegExp(`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS ([a-z_]+) `, 'g')
  return [...sql.matchAll(re)].map((m) => m[1])
}

describe('canary questions migration', () => {
  it('is selected by the PostgreSQL CI job', () => {
    expect(import.meta.url).toMatch(/\.postgres\.test\.ts$/)
    expect(fs.readFileSync('.github/workflows/ci.yml', 'utf8')).toContain('tests/unit/*.postgres.test.ts')
  })

  it('is the only 0102 migration', () => {
    const migrations = fs.readdirSync(path.resolve('drizzle')).filter((f) => f.startsWith('0102_'))
    expect(migrations).toEqual([migrationName])
  })

  it('is the only 0103 migration', () => {
    const migrations = fs.readdirSync(path.resolve('drizzle')).filter((f) => f.startsWith('0103_'))
    expect(migrations).toEqual([alertsMigrationName])
  })

  it('creates exactly the columns the schema declares for each table, once 0103 and 0105 have added their own', () => {
    for (const [table, def] of [
      ['kb_canary_questions', kbCanaryQuestions],
      ['kb_canary_runs', kbCanaryRuns],
      ['kb_canary_results', kbCanaryResults],
    ] as const) {
      const declared = Object.values(getTableColumns(def)).map((c) => c.name)
      const added = [...addedColumns(table), ...addedColumns(table, digestMigrationSql)]
      expect([...migrationColumns(table), ...added].sort(), table).toEqual([...declared].sort())
    }
    expect(addedColumns('kb_canary_questions')).toEqual(['drift_state'])
    expect(addedColumns('kb_canary_questions', digestMigrationSql)).toEqual(['drift_reported_at', 'drift_reported_run_id'])
  })

  it('adds the hold setting and the held reason under the names the schema uses', () => {
    expect(addedColumns('orgs')).toEqual([getTableColumns(orgs).canaryHoldsAutoReplies.name])
    expect(addedColumns('ai_assessments')).toEqual([getTableColumns(aiAssessments).heldReason.name])
    expect(alertsMigrationSql).toContain('canary_holds_auto_replies BOOLEAN NOT NULL DEFAULT FALSE')
    expect(alertsMigrationSql).toContain("drift_state TEXT NOT NULL DEFAULT 'new'")
    expect(alertsMigrationSql).toContain("CHECK (drift_state IN ('new', 'passing', 'alerted'))")
  })

  it('declares the one-running index and the per-run uniqueness the queries rely on', () => {
    expect(migrationSql).toContain(
      "CREATE UNIQUE INDEX IF NOT EXISTS kb_canary_runs_one_running ON kb_canary_runs (org_id) WHERE status = 'running';"
    )
    expect(migrationSql).toMatch(/UNIQUE \(run_id, canary_id\)/)
  })
})

describe.skipIf(!url)('canary questions on PostgreSQL', () => {
  let admin: postgres.Sql
  let client: postgres.Sql
  const q = () => import('@/lib/db/queries/kb-canaries')

  const input = (question: string, mustInclude = ['14 days'], mustNotInclude: string[] = []) => ({
    question,
    mustInclude,
    mustNotInclude,
    note: null,
  })

  beforeAll(async () => {
    admin = postgres(url!, { max: 1, onnotice: () => {} })
    await admin`CREATE SCHEMA ${admin(schema)}`
    client = postgres(url!, {
      prepare: false,
      max: 10,
      onnotice: () => {},
      connection: { search_path: `${schema},public,pg_catalog`, statement_timeout: 8_000 },
    })
    h.getDb.mockReturnValue(drizzle(client))
    // The tables the migration's foreign keys point at, cut down to the
    // columns these queries touch. Each is keyed the way the real one is.
    await client.unsafe(`
      CREATE TABLE orgs (id SERIAL PRIMARY KEY, name TEXT NOT NULL);
      CREATE TABLE users (id SERIAL PRIMARY KEY, email TEXT UNIQUE);
      CREATE TABLE kb_sync_jobs (
        id SERIAL PRIMARY KEY,
        org_id INTEGER NOT NULL REFERENCES orgs(id),
        kind TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'queued'
      );
      CREATE TABLE kb_articles (
        id SERIAL PRIMARY KEY,
        org_id INTEGER NOT NULL DEFAULT 1 REFERENCES orgs(id),
        question TEXT NOT NULL,
        answer TEXT NOT NULL
      );
      CREATE TABLE ai_assessments (id SERIAL PRIMARY KEY, ticket_id INTEGER NOT NULL UNIQUE);
      -- 0105 also gives leads a run id.
      CREATE TABLE widget_leads (id SERIAL PRIMARY KEY, org_id INTEGER NOT NULL REFERENCES orgs(id));
    `)
    for (const statement of statements(migrationSql)) {
      await client.unsafe(statement)
    }
    // Running it a second time changes nothing.
    await client.unsafe(migrationSql)
    for (const statement of statements(alertsMigrationSql)) {
      await client.unsafe(statement)
    }
    for (const statement of statements(digestMigrationSql)) {
      await client.unsafe(statement)
    }
  })

  afterAll(async () => {
    if (admin) await admin`DROP SCHEMA IF EXISTS ${admin(schema)} CASCADE`
    await client?.end()
    await admin?.end()
  })

  beforeEach(async () => {
    await client`TRUNCATE kb_canary_results, kb_canary_runs, kb_canary_questions, kb_articles, kb_sync_jobs, ai_assessments, users, orgs RESTART IDENTITY CASCADE`
    await client`INSERT INTO orgs (name) VALUES ('Acme'), ('Globex')`
    await client`INSERT INTO users (email) VALUES ('owner@acme.example')`
  })

  const count = async (table: string, where = 'true') => {
    const [{ n }] = await client.unsafe(`SELECT count(*)::int AS n FROM ${table} WHERE ${where}`)
    return n as number
  }

  it('names the per-run uniqueness constraint the way the schema does', async () => {
    const rows = await client`
      SELECT conname FROM pg_constraint
      WHERE conrelid = ${`${schema}.kb_canary_results`}::regclass AND contype = 'u'`
    expect(rows.map((r) => r.conname)).toEqual(['kb_canary_results_run_id_canary_id_key'])
  })

  describe('workspace scoping', () => {
    it('lists, updates and deletes only the caller workspace’s canaries', async () => {
      const { createCanaryWithinCap, listCanaries, updateCanary, deleteCanary, countCanaries } = await q()
      const a = await createCanaryWithinCap(1, input('Acme refunds?'), 1)
      const b = await createCanaryWithinCap(2, input('Globex refunds?'), null)
      if (!a.ok || !b.ok) throw new Error('setup failed')

      expect((await listCanaries(1)).map((c) => c.question)).toEqual(['Acme refunds?'])
      expect((await listCanaries(2)).map((c) => c.question)).toEqual(['Globex refunds?'])
      expect(await countCanaries(1)).toBe(1)

      expect(await updateCanary(2, a.canary.id, input('hijacked'))).toBeNull()
      expect((await listCanaries(1))[0].question).toBe('Acme refunds?')
      expect(await deleteCanary(2, a.canary.id)).toBe(false)
      expect(await count('kb_canary_questions')).toBe(2)

      const updated = await updateCanary(1, a.canary.id, input('Acme refund window?', ['30 days'], ['14 days']))
      expect(updated).toMatchObject({ id: a.canary.id, question: 'Acme refund window?', mustInclude: ['30 days'], mustNotInclude: ['14 days'] })
      expect(await deleteCanary(1, a.canary.id)).toBe(true)
      expect(await deleteCanary(1, a.canary.id)).toBe(false)
      expect(await listCanaries(1)).toEqual([])
    })

    it('records who created a canary and returns it as stored', async () => {
      const { createCanaryWithinCap } = await q()
      const created = await createCanaryWithinCap(1, { question: 'SSO?', mustInclude: ['SAML'], mustNotInclude: ['LDAP'], note: 'from the sales call' }, 1)
      expect(created).toMatchObject({ ok: true, canary: { question: 'SSO?', mustInclude: ['SAML'], mustNotInclude: ['LDAP'], note: 'from the sales call' } })
      const [row] = await client`SELECT created_by, must_include FROM kb_canary_questions`
      expect(row).toMatchObject({ created_by: 1, must_include: ['SAML'] })
    })

    it('names only the caller workspace’s articles, and ignores bad ids', async () => {
      const { getCanaryArticleTitles } = await q()
      const [mine] = await client`INSERT INTO kb_articles (org_id, question, answer) VALUES (1, 'Refund policy', 'x') RETURNING id`
      const [theirs] = await client`INSERT INTO kb_articles (org_id, question, answer) VALUES (2, 'Globex secrets', 'x') RETURNING id`
      const titles = await getCanaryArticleTitles(1, [mine.id, theirs.id, mine.id, 9999, 0, -1, 1.5])
      expect(titles).toEqual({ [mine.id]: 'Refund policy' })
      expect(await getCanaryArticleTitles(1, [])).toEqual({})
      expect(await getCanaryArticleTitles(1, [0, -4])).toEqual({})
    })
  })

  describe('the per-workspace cap', () => {
    it(`stops at ${MAX_CANARIES_PER_ORG} canaries, and only for that workspace`, async () => {
      const { createCanaryWithinCap } = await q()
      for (let i = 0; i < MAX_CANARIES_PER_ORG; i++) {
        expect((await createCanaryWithinCap(1, input(`Q${i}`), 1)).ok).toBe(true)
      }
      expect(await createCanaryWithinCap(1, input('one too many'), 1)).toEqual({ ok: false, reason: 'cap' })
      expect(await count('kb_canary_questions', 'org_id = 1')).toBe(MAX_CANARIES_PER_ORG)
      expect((await createCanaryWithinCap(2, input('Globex Q'), null)).ok).toBe(true)
    })

    it('holds when many requests arrive at once', async () => {
      const { createCanaryWithinCap } = await q()
      const attempts = MAX_CANARIES_PER_ORG + 3
      const results = await Promise.all(Array.from({ length: attempts }, (_, i) => createCanaryWithinCap(1, input(`Q${i}`), 1)))
      expect(results.filter((r) => r.ok)).toHaveLength(MAX_CANARIES_PER_ORG)
      expect(results.filter((r) => !r.ok)).toHaveLength(3)
      expect(await count('kb_canary_questions', 'org_id = 1')).toBe(MAX_CANARIES_PER_ORG)
    })
  })

  describe('runs', () => {
    const finish = { status: 'completed' as const, total: 0, passed: 0, failed: 0, errored: 0 }

    it('allows one running run per workspace', async () => {
      const { startCanaryRun, finishCanaryRun } = await q()
      const first = await startCanaryRun({ orgId: 1, trigger: 'manual', startedBy: 1 })
      expect(first).toEqual(expect.any(Number))
      expect(await startCanaryRun({ orgId: 1, trigger: 'sync' })).toBeNull()
      expect(await count('kb_canary_runs')).toBe(1)

      // Another workspace is not held up.
      expect(await startCanaryRun({ orgId: 2, trigger: 'sync' })).toEqual(expect.any(Number))

      await finishCanaryRun(first!, 1, { ...finish, total: 2, passed: 1, failed: 1 })
      const [closed] = await client`SELECT status, total, passed, failed, finished_at FROM kb_canary_runs WHERE id = ${first!}`
      expect(closed).toMatchObject({ status: 'completed', total: 2, passed: 1, failed: 1 })
      expect(closed.finished_at).not.toBeNull()
      expect(await startCanaryRun({ orgId: 1, trigger: 'manual' })).toEqual(expect.any(Number))
    })

    it('does not close another workspace’s run', async () => {
      const { startCanaryRun, finishCanaryRun } = await q()
      const run = await startCanaryRun({ orgId: 1, trigger: 'manual' })
      await finishCanaryRun(run!, 2, finish)
      const [row] = await client`SELECT status FROM kb_canary_runs WHERE id = ${run!}`
      expect(row.status).toBe('running')
    })

    it('reclaims a run left running past the stale window as failed, then starts a new one', async () => {
      const { startCanaryRun, CANARY_RUN_STALE_MS } = await q()
      const abandoned = await startCanaryRun({ orgId: 1, trigger: 'sync' })
      await client`UPDATE kb_canary_runs SET started_at = now() - (${CANARY_RUN_STALE_MS + 60_000}::double precision * interval '1 millisecond') WHERE id = ${abandoned!}`
      const fresh = await startCanaryRun({ orgId: 1, trigger: 'manual' })
      expect(fresh).toEqual(expect.any(Number))
      expect(fresh).not.toBe(abandoned)
      const [old] = await client`SELECT status, skip_reason, finished_at FROM kb_canary_runs WHERE id = ${abandoned!}`
      expect(old).toMatchObject({ status: 'failed', skip_reason: 'The run did not finish.' })
      expect(old.finished_at).not.toBeNull()
    })

    it('leaves a run that is still inside the stale window alone', async () => {
      const { startCanaryRun, CANARY_RUN_STALE_MS } = await q()
      const live = await startCanaryRun({ orgId: 1, trigger: 'sync' })
      await client`UPDATE kb_canary_runs SET started_at = now() - (${CANARY_RUN_STALE_MS - 60_000}::double precision * interval '1 millisecond') WHERE id = ${live!}`
      expect(await startCanaryRun({ orgId: 1, trigger: 'manual' })).toBeNull()
      const [row] = await client`SELECT status FROM kb_canary_runs WHERE id = ${live!}`
      expect(row.status).toBe('running')
    })

    it('does not reclaim another workspace’s stale run', async () => {
      const { startCanaryRun, CANARY_RUN_STALE_MS } = await q()
      const other = await startCanaryRun({ orgId: 2, trigger: 'sync' })
      await client`UPDATE kb_canary_runs SET started_at = now() - (${CANARY_RUN_STALE_MS * 2}::double precision * interval '1 millisecond') WHERE id = ${other!}`
      await startCanaryRun({ orgId: 1, trigger: 'manual' })
      const [row] = await client`SELECT status FROM kb_canary_runs WHERE id = ${other!}`
      expect(row.status).toBe('running')
    })

    it('links a run to its sync job, and keeps the run when the job is removed', async () => {
      const { startCanaryRun } = await q()
      const [job] = await client`INSERT INTO kb_sync_jobs (org_id, kind) VALUES (1, 'notion') RETURNING id`
      const run = await startCanaryRun({ orgId: 1, trigger: 'sync', syncJobId: job.id })
      expect((await client`SELECT sync_job_id FROM kb_canary_runs WHERE id = ${run!}`)[0].sync_job_id).toBe(job.id)
      await client`DELETE FROM kb_sync_jobs WHERE id = ${job.id}`
      expect((await client`SELECT sync_job_id FROM kb_canary_runs WHERE id = ${run!}`)[0].sync_job_id).toBeNull()
    })
  })

  describe('results', () => {
    it('ignores a second result for the same canary in the same run', async () => {
      const { createCanaryWithinCap, startCanaryRun, recordCanaryResult } = await q()
      const c = await createCanaryWithinCap(1, input('Refunds?'), 1)
      if (!c.ok) throw new Error('setup failed')
      const run = await startCanaryRun({ orgId: 1, trigger: 'manual' })
      await recordCanaryResult({ runId: run!, orgId: 1, canaryId: c.canary.id, outcome: 'pass', articleIds: [3] })
      await recordCanaryResult({ runId: run!, orgId: 1, canaryId: c.canary.id, outcome: 'fail', missing: ['14 days'] })
      const rows = await client`SELECT outcome, missing, stale, article_ids FROM kb_canary_results`
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({ outcome: 'pass', missing: [], stale: [], article_ids: [3] })
    })

    it('removes a canary’s results with the canary', async () => {
      const { createCanaryWithinCap, startCanaryRun, recordCanaryResult, deleteCanary } = await q()
      const a = await createCanaryWithinCap(1, input('A?'), 1)
      const b = await createCanaryWithinCap(1, input('B?'), 1)
      if (!a.ok || !b.ok) throw new Error('setup failed')
      const run = await startCanaryRun({ orgId: 1, trigger: 'manual' })
      await recordCanaryResult({ runId: run!, orgId: 1, canaryId: a.canary.id, outcome: 'pass' })
      await recordCanaryResult({ runId: run!, orgId: 1, canaryId: b.canary.id, outcome: 'fail' })
      await deleteCanary(1, a.canary.id)
      expect(await count('kb_canary_results', `canary_id = ${a.canary.id}`)).toBe(0)
      expect(await count('kb_canary_results', `canary_id = ${b.canary.id}`)).toBe(1)
      expect(await count('kb_canary_runs')).toBe(1)
    })

    it('keeps the newest runs, and their results, when pruning', async () => {
      const { createCanaryWithinCap, startCanaryRun, finishCanaryRun, recordCanaryResult, pruneCanaryRuns } = await q()
      const c = await createCanaryWithinCap(1, input('Refunds?'), 1)
      if (!c.ok) throw new Error('setup failed')
      const runs: number[] = []
      for (let i = 0; i < 5; i++) {
        const run = await startCanaryRun({ orgId: 1, trigger: 'manual' })
        await recordCanaryResult({ runId: run!, orgId: 1, canaryId: c.canary.id, outcome: 'pass' })
        await finishCanaryRun(run!, 1, { status: 'completed', total: 1, passed: 1, failed: 0, errored: 0 })
        runs.push(run!)
      }
      const otherRun = await startCanaryRun({ orgId: 2, trigger: 'manual' })
      await finishCanaryRun(otherRun!, 2, { status: 'completed', total: 0, passed: 0, failed: 0, errored: 0 })

      await pruneCanaryRuns(1, 2)

      const kept = (await client`SELECT id FROM kb_canary_runs WHERE org_id = 1 ORDER BY id`).map((r) => r.id)
      expect(kept).toEqual(runs.slice(-2))
      const resultRuns = (await client`SELECT run_id FROM kb_canary_results ORDER BY run_id`).map((r) => r.run_id)
      expect(resultRuns).toEqual(runs.slice(-2))
      expect(await count('kb_canary_runs', 'org_id = 2')).toBe(1)
    })

    it('never prunes a run that is still going', async () => {
      const { startCanaryRun, finishCanaryRun, pruneCanaryRuns } = await q()
      const old = await startCanaryRun({ orgId: 1, trigger: 'manual' })
      // A run still marked running but older than the ones kept.
      for (let i = 0; i < 3; i++) {
        await client`INSERT INTO kb_canary_runs (org_id, trigger, status) VALUES (1, 'manual', 'completed')`
      }
      await pruneCanaryRuns(1, 1)
      const left = (await client`SELECT id, status FROM kb_canary_runs ORDER BY id`).map((r) => [r.id, r.status])
      expect(left).toContainEqual([old!, 'running'])
      expect(left).toHaveLength(2)
      await finishCanaryRun(old!, 1, { status: 'completed', total: 0, passed: 0, failed: 0, errored: 0 })
    })
  })

  describe('listCanariesWithResults', () => {
    it('returns each canary with its latest result, and the latest run', async () => {
      const { createCanaryWithinCap, startCanaryRun, finishCanaryRun, recordCanaryResult, listCanariesWithResults } = await q()
      const a = await createCanaryWithinCap(1, input('A?'), 1)
      const b = await createCanaryWithinCap(1, input('B?'), 1)
      if (!a.ok || !b.ok) throw new Error('setup failed')
      const close = (id: number) => finishCanaryRun(id, 1, { status: 'completed', total: 2, passed: 1, failed: 1, errored: 0 })

      const run1 = await startCanaryRun({ orgId: 1, trigger: 'sync' })
      await recordCanaryResult({ runId: run1!, orgId: 1, canaryId: a.canary.id, outcome: 'fail', missing: ['14 days'], articleIds: [4] })
      await close(run1!)
      const run2 = await startCanaryRun({ orgId: 1, trigger: 'manual' })
      await recordCanaryResult({
        runId: run2!,
        orgId: 1,
        canaryId: a.canary.id,
        outcome: 'fail',
        stale: [{ phrase: '30 days', articleId: 9 }],
        articleIds: [9, 4],
      })
      await close(run2!)

      const { canaries, latestRun } = await listCanariesWithResults(1)
      expect(latestRun).toMatchObject({ id: run2, trigger: 'manual', status: 'completed', total: 2, passed: 1, failed: 1 })
      expect(canaries.map((c) => c.id)).toEqual([a.canary.id, b.canary.id])
      expect(canaries[0].lastResult).toMatchObject({
        runId: run2,
        outcome: 'fail',
        missing: [],
        stale: [{ phrase: '30 days', articleId: 9 }],
        articleIds: [9, 4],
        editedSince: false,
      })
      expect(canaries[1].lastResult).toBeNull()
    })

    it('marks a result as out of date once the canary is edited', async () => {
      const { createCanaryWithinCap, startCanaryRun, recordCanaryResult, updateCanary, listCanariesWithResults } = await q()
      const a = await createCanaryWithinCap(1, input('A?'), 1)
      if (!a.ok) throw new Error('setup failed')
      const run = await startCanaryRun({ orgId: 1, trigger: 'manual' })
      await recordCanaryResult({ runId: run!, orgId: 1, canaryId: a.canary.id, outcome: 'pass' })
      // The canary was created a moment before its result, as it would be.
      await client`UPDATE kb_canary_questions SET created_at = now() - interval '2 seconds', updated_at = now() - interval '2 seconds'`
      await client`UPDATE kb_canary_results SET created_at = now() - interval '1 second'`
      expect((await listCanariesWithResults(1)).canaries[0].lastResult?.editedSince).toBe(false)

      await updateCanary(1, a.canary.id, input('A, reworded?'))
      expect((await listCanariesWithResults(1)).canaries[0].lastResult?.editedSince).toBe(true)
    })

    it('shows nothing from another workspace', async () => {
      const { createCanaryWithinCap, startCanaryRun, recordCanaryResult, listCanariesWithResults } = await q()
      const theirs = await createCanaryWithinCap(2, input('Globex?'), null)
      if (!theirs.ok) throw new Error('setup failed')
      const run = await startCanaryRun({ orgId: 2, trigger: 'manual' })
      await recordCanaryResult({ runId: run!, orgId: 2, canaryId: theirs.canary.id, outcome: 'pass' })
      expect(await listCanariesWithResults(1)).toEqual({ canaries: [], latestRun: null })
    })
  })

  describe('check constraints', () => {
    it('rejects an unknown trigger, status or outcome', async () => {
      const [c] = await client`INSERT INTO kb_canary_questions (org_id, question) VALUES (1, 'Q') RETURNING id`
      await expect(client`INSERT INTO kb_canary_runs (org_id, trigger) VALUES (1, 'cron')`).rejects.toThrow(/check constraint/)
      await expect(client`INSERT INTO kb_canary_runs (org_id, trigger, status) VALUES (1, 'manual', 'paused')`).rejects.toThrow(/check constraint/)
      const [run] = await client`INSERT INTO kb_canary_runs (org_id, trigger, status) VALUES (1, 'manual', 'completed') RETURNING id`
      await expect(
        client`INSERT INTO kb_canary_results (run_id, canary_id, org_id, outcome) VALUES (${run.id}, ${c.id}, 1, 'maybe')`
      ).rejects.toThrow(/check constraint/)
      for (const trigger of ['sync', 'embedding_change', 'manual']) {
        await client`INSERT INTO kb_canary_runs (org_id, trigger, status) VALUES (1, ${trigger}, 'completed')`
      }
      for (const status of ['completed', 'skipped', 'failed']) {
        await client`INSERT INTO kb_canary_runs (org_id, trigger, status) VALUES (1, 'manual', ${status})`
      }
      for (const outcome of ['pass', 'fail', 'error']) {
        const [r] = await client`INSERT INTO kb_canary_runs (org_id, trigger, status) VALUES (1, 'manual', 'completed') RETURNING id`
        await client`INSERT INTO kb_canary_results (run_id, canary_id, org_id, outcome) VALUES (${r.id}, ${c.id}, 1, ${outcome})`
      }
      expect(await count('kb_canary_results')).toBe(3)
    })
  })

  describe('drift alerts and the review hold (0103)', () => {
    /** Inserts a canary with explicit timestamps and drift state; returns its id. */
    const addCanary = async (orgId: number, question: string, driftState = 'new', updatedAgo = '10 minutes') => {
      const [row] = await client`
        INSERT INTO kb_canary_questions (org_id, question, must_include, drift_state, created_at, updated_at)
        VALUES (${orgId}, ${question}, '["14 days"]'::jsonb, ${driftState}, now() - ${updatedAgo}::interval, now() - ${updatedAgo}::interval)
        RETURNING id`
      return row.id as number
    }
    /** Records one result in its own completed run, created `ago` before now. */
    const addResult = async (orgId: number, canaryId: number, outcome: string, ago: string) => {
      const [run] = await client`INSERT INTO kb_canary_runs (org_id, trigger, status) VALUES (${orgId}, 'sync', 'completed') RETURNING id`
      await client`
        INSERT INTO kb_canary_results (run_id, canary_id, org_id, outcome, created_at)
        VALUES (${run.id}, ${canaryId}, ${orgId}, ${outcome}, now() - ${ago}::interval)`
    }
    const stateOf = async (id: number) => (await client`SELECT drift_state FROM kb_canary_questions WHERE id = ${id}`)[0].drift_state as string
    const rowOf = async (id: number) => {
      const { listCanaries } = await q()
      const [orgId] = (await client`SELECT org_id FROM kb_canary_questions WHERE id = ${id}`).map((r) => r.org_id as number)
      const row = (await listCanaries(orgId)).find((c) => c.id === id)
      if (!row) throw new Error('canary not found')
      return row
    }

    it('applies twice cleanly, leaving one check constraint and the columns in place', async () => {
      await client.unsafe(alertsMigrationSql)
      await client.unsafe(alertsMigrationSql)
      const constraints = await client`SELECT conname FROM pg_constraint WHERE conname = 'kb_canary_questions_drift_state_check' AND conrelid = ${`${schema}.kb_canary_questions`}::regclass`
      expect(constraints).toHaveLength(1)
      const cols = await client`
        SELECT table_name, column_name, is_nullable, column_default FROM information_schema.columns
        WHERE table_schema = ${schema} AND column_name IN ('drift_state', 'canary_holds_auto_replies', 'held_reason')
        ORDER BY table_name`
      expect(cols.map((c) => [c.table_name, c.column_name, c.is_nullable])).toEqual([
        ['ai_assessments', 'held_reason', 'YES'],
        ['kb_canary_questions', 'drift_state', 'NO'],
        ['orgs', 'canary_holds_auto_replies', 'NO'],
      ])
    })

    it('defaults new canaries to new, workspaces to no hold, and assessments to no held reason', async () => {
      const { createCanaryWithinCap, getCanaryHoldSetting } = await q()
      const c = await createCanaryWithinCap(1, input('Refunds?'), 1)
      if (!c.ok) throw new Error('setup failed')
      expect(c.canary.driftState).toBe('new')
      expect(await getCanaryHoldSetting(1)).toBe(false)
      await client`INSERT INTO ai_assessments (ticket_id) VALUES (1)`
      expect((await client`SELECT held_reason FROM ai_assessments`)[0].held_reason).toBeNull()
    })

    it('rejects an unknown drift state', async () => {
      const id = await addCanary(1, 'Q')
      await expect(client`UPDATE kb_canary_questions SET drift_state = 'paused' WHERE id = ${id}`).rejects.toThrow(/check constraint/)
      await expect(client`INSERT INTO kb_canary_questions (org_id, question, drift_state) VALUES (1, 'Q2', 'firing')`).rejects.toThrow(/check constraint/)
      for (const state of ['new', 'passing', 'alerted']) {
        await client`UPDATE kb_canary_questions SET drift_state = ${state} WHERE id = ${id}`
      }
    })

    describe('the backfill', () => {
      it('arms only canaries whose latest decided result is a pass recorded after their last edit', async () => {
        // Latest decided result is a pass after the edit: armed.
        const passed = await addCanary(1, 'passed', 'new', '10 minutes')
        await addResult(1, passed, 'fail', '8 minutes')
        await addResult(1, passed, 'pass', '5 minutes')
        // A later error does not count as decided, so the pass before it is still the latest decided result.
        const passedThenError = await addCanary(1, 'passed then error', 'new', '10 minutes')
        await addResult(1, passedThenError, 'pass', '6 minutes')
        await addResult(1, passedThenError, 'error', '2 minutes')
        // Latest decided result is a failure: stays new.
        const failed = await addCanary(1, 'failed', 'new', '10 minutes')
        await addResult(1, failed, 'pass', '8 minutes')
        await addResult(1, failed, 'fail', '5 minutes')
        // Passed, but edited since: stays new.
        const editedSince = await addCanary(1, 'edited since', 'new', '1 minute')
        await addResult(1, editedSince, 'pass', '5 minutes')
        // Never checked, or only errors: stays new.
        const never = await addCanary(1, 'never checked', 'new', '10 minutes')
        const onlyErrors = await addCanary(2, 'only errors', 'new', '10 minutes')
        await addResult(2, onlyErrors, 'error', '5 minutes')
        // Already alerted: the backfill never touches a canary that is not new.
        const alerted = await addCanary(2, 'alerted', 'alerted', '10 minutes')
        await addResult(2, alerted, 'pass', '5 minutes')

        await client.unsafe(alertsMigrationSql)

        expect(await stateOf(passed)).toBe('passing')
        expect(await stateOf(passedThenError)).toBe('passing')
        expect(await stateOf(failed)).toBe('new')
        expect(await stateOf(editedSince)).toBe('new')
        expect(await stateOf(never)).toBe('new')
        expect(await stateOf(onlyErrors)).toBe('new')
        expect(await stateOf(alerted)).toBe('alerted')
      })

      it('orders by run, not by timestamp, to find the latest result', async () => {
        // The later run holds the failure even though its timestamp is older.
        const id = await addCanary(1, 'ordered by run', 'new', '10 minutes')
        await addResult(1, id, 'pass', '2 minutes')
        await addResult(1, id, 'fail', '3 minutes')
        await client.unsafe(alertsMigrationSql)
        expect(await stateOf(id)).toBe('new')
      })
    })

    describe('applyCanaryDrift', () => {
      it('moves passing to alerted on an automatic failure and claims the alert', async () => {
        const { applyCanaryDrift } = await q()
        const id = await addCanary(1, 'Q', 'passing')
        expect(await applyCanaryDrift(1, await rowOf(id), 'fail', true)).toBe(true)
        expect(await stateOf(id)).toBe('alerted')
      })

      it('claims no alert for a transition that is not drift, but still records it', async () => {
        const { applyCanaryDrift } = await q()
        const fresh = await addCanary(1, 'new', 'new')
        expect(await applyCanaryDrift(1, await rowOf(fresh), 'pass', true)).toBe(false)
        expect(await stateOf(fresh)).toBe('passing')
        const alerted = await addCanary(1, 'alerted', 'alerted')
        expect(await applyCanaryDrift(1, await rowOf(alerted), 'pass', false)).toBe(false)
        expect(await stateOf(alerted)).toBe('passing')
        const manual = await addCanary(1, 'manual', 'passing')
        expect(await applyCanaryDrift(1, await rowOf(manual), 'fail', false)).toBe(false)
        expect(await stateOf(manual)).toBe('passing')
      })

      it('claims an alert once when two checks race for it', async () => {
        const { applyCanaryDrift } = await q()
        const id = await addCanary(1, 'Q', 'passing')
        const row = await rowOf(id)
        const claims = await Promise.all([applyCanaryDrift(1, row, 'fail', true), applyCanaryDrift(1, row, 'fail', true)])
        expect(claims.filter(Boolean)).toHaveLength(1)
        expect(await stateOf(id)).toBe('alerted')
        // A third check that read the old state claims nothing either.
        expect(await applyCanaryDrift(1, row, 'fail', true)).toBe(false)
      })

      it('leaves a canary edited during the run alone', async () => {
        const { applyCanaryDrift, updateCanary } = await q()
        const id = await addCanary(1, 'Q', 'passing')
        const seen = await rowOf(id)
        await updateCanary(1, id, input('Q, reworded'))
        // The edit re-armed it as new; put it back to passing so only the edit time differs.
        await client`UPDATE kb_canary_questions SET drift_state = 'passing' WHERE id = ${id}`
        expect(await applyCanaryDrift(1, seen, 'fail', true)).toBe(false)
        expect(await stateOf(id)).toBe('passing')
      })

      it('clears the daily email marker when a canary passes again, so its next drift is listed again', async () => {
        const { applyCanaryDrift } = await q()
        const [run] = await client`INSERT INTO digest_runs (org_id, local_date) VALUES (1, '2026-12-04') RETURNING id`
        const markersOf = async (id: number) =>
          (await client`SELECT drift_reported_at, drift_reported_run_id FROM kb_canary_questions WHERE id = ${id}`)[0]
        const id = await addCanary(1, 'Q', 'alerted')
        await client`UPDATE kb_canary_questions SET drift_reported_at = now(), drift_reported_run_id = ${run.id} WHERE id = ${id}`

        // Still failing: the marker stays, so the same drift is not listed twice.
        expect(await applyCanaryDrift(1, await rowOf(id), 'fail', true)).toBe(false)
        expect((await markersOf(id)).drift_reported_run_id).toBe(run.id)

        // Passing again: back to armed, with the marker and run id cleared.
        expect(await applyCanaryDrift(1, await rowOf(id), 'pass', true)).toBe(false)
        expect(await stateOf(id)).toBe('passing')
        expect(await markersOf(id)).toEqual({ drift_reported_at: null, drift_reported_run_id: null })

        // The next drift is a fresh alert that the daily email has not listed.
        expect(await applyCanaryDrift(1, await rowOf(id), 'fail', true)).toBe(true)
        expect(await stateOf(id)).toBe('alerted')
        expect((await markersOf(id)).drift_reported_at).toBeNull()
      })

      it('never moves another workspace’s canary', async () => {
        const { applyCanaryDrift } = await q()
        const id = await addCanary(2, 'Globex', 'passing')
        expect(await applyCanaryDrift(1, await rowOf(id), 'fail', true)).toBe(false)
        expect(await stateOf(id)).toBe('passing')
      })
    })

    it('updateCanary re-arms a canary as new', async () => {
      const { updateCanary } = await q()
      for (const state of ['passing', 'alerted']) {
        const id = await addCanary(1, `Q ${state}`, state)
        const updated = await updateCanary(1, id, input('Edited?'))
        expect(updated?.driftState).toBe('new')
        expect(await stateOf(id)).toBe('new')
      }
      // Another workspace's edit attempt changes nothing.
      const theirs = await addCanary(2, 'Globex', 'alerted')
      expect(await updateCanary(1, theirs, input('hijack'))).toBeNull()
      expect(await stateOf(theirs)).toBe('alerted')
    })

    describe('the review hold', () => {
      it('saves the setting per workspace', async () => {
        const { getCanaryHoldSetting, setCanaryHoldSetting } = await q()
        await setCanaryHoldSetting(1, true)
        expect(await getCanaryHoldSetting(1)).toBe(true)
        expect(await getCanaryHoldSetting(2)).toBe(false)
        await setCanaryHoldSetting(1, false)
        expect(await getCanaryHoldSetting(1)).toBe(false)
        expect(await getCanaryHoldSetting(999)).toBe(false)
      })

      it('holds only with the setting on and a current failure', async () => {
        const { canaryHoldActive, setCanaryHoldSetting } = await q()
        const id = await addCanary(1, 'Q', 'alerted', '10 minutes')
        await addResult(1, id, 'fail', '5 minutes')
        expect(await canaryHoldActive(1)).toBe(false)
        await setCanaryHoldSetting(1, true)
        expect(await canaryHoldActive(1)).toBe(true)
      })

      it('does not hold for a canary that could not be checked', async () => {
        const { canaryHoldActive, setCanaryHoldSetting } = await q()
        await setCanaryHoldSetting(1, true)
        const id = await addCanary(1, 'Q', 'passing', '10 minutes')
        await addResult(1, id, 'fail', '6 minutes')
        await addResult(1, id, 'error', '5 minutes')
        expect(await canaryHoldActive(1)).toBe(false)
      })

      it('does not hold once the canary passes again', async () => {
        const { canaryHoldActive, setCanaryHoldSetting } = await q()
        await setCanaryHoldSetting(1, true)
        const id = await addCanary(1, 'Q', 'passing', '10 minutes')
        await addResult(1, id, 'fail', '6 minutes')
        await addResult(1, id, 'pass', '5 minutes')
        expect(await canaryHoldActive(1)).toBe(false)
      })

      it('does not hold for a failure recorded before the canary was edited', async () => {
        const { canaryHoldActive, setCanaryHoldSetting } = await q()
        await setCanaryHoldSetting(1, true)
        const id = await addCanary(1, 'Q', 'new', '1 minute')
        await addResult(1, id, 'fail', '5 minutes')
        expect(await canaryHoldActive(1)).toBe(false)
      })

      it('holds when any one canary is failing', async () => {
        const { canaryHoldActive, setCanaryHoldSetting } = await q()
        await setCanaryHoldSetting(1, true)
        const ok = await addCanary(1, 'ok', 'passing', '10 minutes')
        await addResult(1, ok, 'pass', '5 minutes')
        const bad = await addCanary(1, 'bad', 'alerted', '10 minutes')
        await addResult(1, bad, 'fail', '5 minutes')
        expect(await canaryHoldActive(1)).toBe(true)
      })

      it('is scoped to its workspace both ways', async () => {
        const { canaryHoldActive, setCanaryHoldSetting } = await q()
        // Workspace 2 fails but has the hold off; workspace 1 has it on with nothing failing.
        await setCanaryHoldSetting(1, true)
        const theirs = await addCanary(2, 'Globex', 'alerted', '10 minutes')
        await addResult(2, theirs, 'fail', '5 minutes')
        const mine = await addCanary(1, 'Acme', 'passing', '10 minutes')
        await addResult(1, mine, 'pass', '5 minutes')
        expect(await canaryHoldActive(1)).toBe(false)
        expect(await canaryHoldActive(2)).toBe(false)
        await setCanaryHoldSetting(2, true)
        expect(await canaryHoldActive(2)).toBe(true)
        expect(await canaryHoldActive(1)).toBe(false)
        expect(await canaryHoldActive(999)).toBe(false)
      })

      it('does not hold with no canaries at all', async () => {
        const { canaryHoldActive, setCanaryHoldSetting } = await q()
        await setCanaryHoldSetting(1, true)
        expect(await canaryHoldActive(1)).toBe(false)
      })
    })
  })
})
