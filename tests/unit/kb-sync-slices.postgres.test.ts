import { randomUUID } from 'node:crypto'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { runMigrations } from '@/lib/db/migrate'
import {
  claimNextKbSyncJob,
  enqueueKbSyncJob,
  finishKbSyncJob,
  getKbSyncJob,
  nextDueKbSyncJobAt,
  reclaimStuckKbSyncJobs,
  requestCancelKbSyncJob,
  requeueKbSyncJob,
} from '@/lib/db/queries/kb-sync-jobs'
import { createOwnDatabase, type OwnDatabase } from './helpers/pg-own-database'

const h = vi.hoisted(() => ({ getDb: vi.fn() }))
vi.mock('@/lib/db/drizzle', () => h)

const url = process.env.TEST_ACTIVITY_DATABASE_URL

describe.skipIf(!url)('site import queue on PostgreSQL', () => {
  let own: OwnDatabase
  let first: postgres.Sql
  let second: postgres.Sql
  let orgA: number
  let orgB: number

  beforeAll(async () => {
    own = await createOwnDatabase(url!, `kb_slices_${randomUUID().replaceAll('-', '')}`)
    const config = { max: 1, prepare: false, onnotice: () => {}, connection: { lock_timeout: 10_000, statement_timeout: 15_000 } }
    first = postgres(own.url, config)
    second = postgres(own.url, config)
    h.getDb.mockReturnValue(drizzle(first))
    await runMigrations()
    const [a, b] = await first<{ id: number }[]>`
      INSERT INTO orgs (name) VALUES ('Site workspace A'), ('Site workspace B') RETURNING id
    `
    orgA = a.id
    orgB = b.id
  }, 120_000)

  beforeEach(async () => {
    h.getDb.mockReset().mockReturnValue(drizzle(first))
    await first`DELETE FROM kb_sync_jobs`
    await first`DELETE FROM kb_url_sites`
  })

  afterAll(async () => {
    try {
      await Promise.all([first?.end({ timeout: 5 }), second?.end({ timeout: 5 })])
    } finally {
      await own?.drop()
    }
  })

  async function site(orgId: number, host: string, prefix: string) {
    const [row] = await first<{ id: number }[]>`
      INSERT INTO kb_url_sites (org_id, host, path_prefix, root_url, page_cap)
      VALUES (${orgId}, ${host}, ${prefix}, ${`https://${host}${prefix}`}, 50) RETURNING id
    `
    return row.id
  }

  async function queue(orgId: number, siteId: number) {
    const job = await enqueueKbSyncJob({ orgId, kind: 'url_site', siteId })
    if (!job) throw new Error('Could not enqueue the test site')
    return job.id
  }

  function claimTogether() {
    h.getDb.mockReturnValueOnce(drizzle(first)).mockReturnValueOnce(drizzle(second))
    return Promise.all([claimNextKbSyncJob('site'), claimNextKbSyncJob('site')])
  }

  it('keeps pages and jobs scoped to their site and workspace', async () => {
    const siteId = await site(orgA, 'docs.example.org', '/')
    await expect(first`
      INSERT INTO kb_url_pages (org_id, site_id, url) VALUES (${orgB}, ${siteId}, 'https://docs.example.org/')
    `).rejects.toMatchObject({ code: '23503' })
    await expect(first`
      INSERT INTO kb_sync_jobs (org_id, kind, site_id, site_host)
      VALUES (${orgB}, 'url_site', ${siteId}, 'docs.example.org')
    `).rejects.toMatchObject({ code: '23503' })
    await expect(first`
      INSERT INTO kb_sync_jobs (org_id, kind, site_id, site_host)
      VALUES (${orgA}, 'url_site', ${siteId}, 'wrong.example.org')
    `).rejects.toMatchObject({ code: '23503' })
    await expect(enqueueKbSyncJob({ orgId: orgB, kind: 'url_site', siteId })).resolves.toBeNull()
    await expect(requestCancelKbSyncJob(orgB, siteId)).resolves.toBe('not_active')
  })

  it('removes pages, batches and jobs with their site', async () => {
    const siteId = await site(orgA, 'docs.example.org', '/')
    const jobId = await queue(orgA, siteId)
    await first`INSERT INTO kb_url_batches (site_id, seq) VALUES (${siteId}, 1)`
    await first`
      INSERT INTO kb_url_pages (org_id, site_id, url) VALUES (${orgA}, ${siteId}, 'https://docs.example.org/')
    `
    await first`DELETE FROM kb_url_sites WHERE id = ${siteId}`
    expect(await first`SELECT id FROM kb_url_pages WHERE site_id = ${siteId}`).toEqual([])
    expect(await first`SELECT seq FROM kb_url_batches WHERE site_id = ${siteId}`).toEqual([])
    expect(await getKbSyncJob(jobId)).toBeNull()
  })

  it.each(['workspace', 'host'] as const)('claims one job at a time for a shared %s across worker connections', async (shared) => {
    const secondOrg = shared === 'workspace' ? orgA : orgB
    const secondHost = shared === 'host' ? 'one.example.org' : 'two.example.org'
    const ids = [
      await queue(orgA, await site(orgA, 'one.example.org', '/docs')),
      await queue(secondOrg, await site(secondOrg, secondHost, '/guide')),
    ]
    const claimed = (await claimTogether()).filter((job) => job !== null)
    expect(claimed).toHaveLength(1)
    expect(ids).toContain(claimed[0].id)
    expect(await claimNextKbSyncJob('site')).toBeNull()
    await expect(finishKbSyncJob(claimed[0].id, claimed[0].attempts, { status: 'succeeded' })).resolves.toBe(true)
    expect((await claimNextKbSyncJob('site'))?.id).toBe(ids.find((id) => id !== claimed[0].id))
  })

  it('allows unrelated site jobs to run at the same time and keeps the regular sync lane separate', async () => {
    const ids = [
      await queue(orgA, await site(orgA, 'one.example.org', '/')),
      await queue(orgB, await site(orgB, 'two.example.org', '/')),
    ]
    const notion = await enqueueKbSyncJob({ orgId: orgA, kind: 'notion' })
    if (!notion) throw new Error('Could not enqueue the test sync')
    const claimed = await claimTogether()
    expect(claimed.map((job) => job?.id).sort()).toEqual(ids.sort())
    expect((await claimNextKbSyncJob('sync'))?.id).toBe(notion.id)
    expect(await claimNextKbSyncJob('sync')).toBeNull()
  })

  it('protects the workspace and host limits even when a writer bypasses the queue helper', async () => {
    const running = await queue(orgA, await site(orgA, 'one.example.org', '/docs'))
    const sameOrg = await queue(orgA, await site(orgA, 'two.example.org', '/'))
    const sameHost = await queue(orgB, await site(orgB, 'one.example.org', '/guide'))
    await first`UPDATE kb_sync_jobs SET status = 'running' WHERE id = ${running}`
    for (const jobId of [sameOrg, sameHost]) {
      await expect(second`UPDATE kb_sync_jobs SET status = 'running' WHERE id = ${jobId}`)
        .rejects.toMatchObject({ code: '23505' })
    }
  })

  it('deduplicates a site enqueue and fences requeues by the current attempt', async () => {
    const siteId = await site(orgA, 'docs.example.org', '/')
    const jobId = await queue(orgA, siteId)
    expect(await enqueueKbSyncJob({ orgId: orgA, kind: 'url_site', siteId, pullForward: true }))
      .toMatchObject({ id: jobId, created: false })
    const running = (await claimNextKbSyncJob('site'))!
    expect(running.id).toBe(jobId)
    await expect(requeueKbSyncJob(jobId, running.attempts - 1, { madeProgress: true })).resolves.toBe(false)
    const due = new Date(Date.now() + 60_000)
    await expect(requeueKbSyncJob(jobId, running.attempts, { madeProgress: false, waiting: true, notBefore: due })).resolves.toBe(true)
    expect(await getKbSyncJob(jobId)).toMatchObject({ status: 'queued', idle_slices: 0 })
    expect(new Date((await nextDueKbSyncJobAt('site'))!).toISOString()).toBe(due.toISOString())
    expect(await claimNextKbSyncJob('site')).toBeNull()
    expect(await enqueueKbSyncJob({ orgId: orgA, kind: 'url_site', siteId, pullForward: true }))
      .toMatchObject({ id: jobId, created: false })
    expect(await claimNextKbSyncJob('site')).toMatchObject({ id: jobId, attempts: running.attempts + 1 })
    await expect(requeueKbSyncJob(jobId, running.attempts, { madeProgress: true })).resolves.toBe(false)
  })

  it('cancels queued work immediately and requests cancellation of running work', async () => {
    const siteId = await site(orgA, 'docs.example.org', '/')
    const queued = await queue(orgA, siteId)
    await expect(requestCancelKbSyncJob(orgA, siteId)).resolves.toBe('cancelled')
    expect(await getKbSyncJob(queued)).toMatchObject({ status: 'cancelled', detail: 'Import stopped before it started' })
    const replacement = await queue(orgA, siteId)
    await claimNextKbSyncJob('site')
    await expect(requestCancelKbSyncJob(orgA, siteId)).resolves.toBe('requested')
    expect(await getKbSyncJob(replacement)).toMatchObject({ status: 'running', cancel_requested: true })
  })

  it('leaves the queued job that finishes a site removal in place when a stop arrives', async () => {
    const siteId = await site(orgA, 'docs.example.org', '/')
    const jobId = await queue(orgA, siteId)
    await first`UPDATE kb_url_sites SET status = 'deleting' WHERE id = ${siteId}`
    await expect(requestCancelKbSyncJob(orgA, siteId)).resolves.toBe('requested')
    expect(await getKbSyncJob(jobId)).toMatchObject({ status: 'queued', cancel_requested: true })
    expect(await claimNextKbSyncJob('site')).toMatchObject({ id: jobId, cancel_requested: true })
  })

  it('keeps a taken-back sync job in its place and leaves site jobs to go to the back', async () => {
    const [notion] = await first<{ id: number }[]>`
      INSERT INTO kb_sync_jobs (org_id, kind, status, attempts, started_at, heartbeat_at, queued_at)
      VALUES (${orgA}, 'notion', 'running', 1, now() - interval '1 hour', now() - interval '1 hour', now() - interval '2 hours')
      RETURNING id
    `
    const siteId = await site(orgB, 'docs.example.org', '/')
    const siteJob = await queue(orgB, siteId)
    await first`UPDATE kb_sync_jobs SET status = 'running', attempts = 1, heartbeat_at = now() - interval '1 hour', queued_at = now() - interval '2 hours' WHERE id = ${siteJob}`

    await expect(reclaimStuckKbSyncJobs(60_000, 5)).resolves.toBe(2)

    const [kept] = await first`SELECT status, finished_at, queued_at < now() - interval '1 hour' AS in_place FROM kb_sync_jobs WHERE id = ${notion.id}`
    expect(kept).toMatchObject({ status: 'queued', finished_at: null, in_place: true })
    const [moved] = await first`SELECT status, queued_at < now() - interval '1 hour' AS in_place FROM kb_sync_jobs WHERE id = ${siteJob}`
    expect(moved).toMatchObject({ status: 'queued', in_place: false })
  })

  it('pulls forward queued work that still has an active batch so it can stop cleanly', async () => {
    const siteId = await site(orgA, 'docs.example.org', '/')
    const jobId = await queue(orgA, siteId)
    await first`INSERT INTO kb_url_batches (site_id, seq, status) VALUES (${siteId}, 1, 'running')`
    await first`UPDATE kb_sync_jobs SET not_before = now() + interval '1 day' WHERE id = ${jobId}`
    expect(await claimNextKbSyncJob('site')).toBeNull()
    await expect(requestCancelKbSyncJob(orgA, siteId)).resolves.toBe('requested')
    expect(await claimNextKbSyncJob('site')).toMatchObject({ id: jobId, cancel_requested: true })
  })

  it('keeps the site identity when a running job queues one follow-up', async () => {
    const siteId = await site(orgA, 'docs.example.org', '/')
    const jobId = await queue(orgA, siteId)
    const running = (await claimNextKbSyncJob('site'))!
    await enqueueKbSyncJob({ orgId: orgA, kind: 'url_site', siteId, rerunIfRunning: true })
    await finishKbSyncJob(jobId, running.attempts, { status: 'succeeded' })
    const followUp = await claimNextKbSyncJob('site')
    expect(followUp?.id).not.toBe(jobId)
    expect(followUp).toMatchObject({ org_id: orgA, site_id: siteId, site_host: 'docs.example.org' })
  })

  it('eventually fails a site job whose slices make no progress', async () => {
    const siteId = await site(orgA, 'docs.example.org', '/')
    const jobId = await queue(orgA, siteId)
    for (let idle = 1; idle <= 10; idle++) {
      const running = (await claimNextKbSyncJob('site'))!
      await requeueKbSyncJob(jobId, running.attempts, { madeProgress: false })
      expect(await getKbSyncJob(jobId)).toMatchObject({
        status: idle < 10 ? 'queued' : 'failed',
        idle_slices: idle,
      })
    }
  })

  it('fails on the third stalled lease while progress slices can keep working', async () => {
    const siteId = await site(orgA, 'docs.example.org', '/')
    const jobId = await queue(orgA, siteId)
    for (let i = 0; i < 12; i++) {
      const running = (await claimNextKbSyncJob('site'))!
      await requeueKbSyncJob(jobId, running.attempts, { madeProgress: true })
    }
    for (let i = 1; i <= 3; i++) {
      expect((await claimNextKbSyncJob('site'))?.id).toBe(jobId)
      await first`UPDATE kb_sync_jobs SET heartbeat_at = now() - interval '10 minutes' WHERE id = ${jobId}`
      await reclaimStuckKbSyncJobs(5 * 60_000, 3)
      expect(await getKbSyncJob(jobId)).toMatchObject({
        status: i < 3 ? 'queued' : 'failed',
        stalls: i,
      })
    }
  })
})
