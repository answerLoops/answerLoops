import { sql } from 'drizzle-orm'
import { getDb } from '../drizzle'
import type { Tx } from './kb-sources'
import { KbSyncLeaseLostError } from '@/lib/kb-sync/errors'

export type KbSyncJobKind = 'notion' | 'github_repo' | 'url_site'
export type KbSyncLane = 'sync' | 'site'
type ConnectedSyncKind = Exclude<KbSyncJobKind, 'url_site'>
type KbSyncJobStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled'
const SITE_CLAIM_LOCK = 727_315_604_114
const SITE_IDLE_SLICE_LIMIT = 10

export interface KbSyncJob {
  id: number
  org_id: number
  kind: KbSyncJobKind
  repo_id: number | null
  site_id: number | null
  site_host: string | null
  cancel_requested: boolean
  stalls: number
  idle_slices: number
  queued_at: string
  status: KbSyncJobStatus
  detail: string | null
  synced_count: number
  progress: number
  total: number
  current_item: string | null
  attempts: number
  heartbeat_at: string | null
  not_before: string | null
  rerun_requested: boolean
  /** Background re-processing only (lib/github/docs-reprocess.ts). */
  reprocess_only: boolean
  created_at: string
  started_at: string | null
  finished_at: string | null
}

type EnqueueOptions = {
  orgId: number
  cooldownMs?: number
  rerunIfRunning?: boolean
  pullForward?: boolean
}

type SiteEnqueue = EnqueueOptions & {
  kind: 'url_site'
  siteId: number
  repoId?: never
  reprocessOnly?: never
}

type SyncEnqueue = EnqueueOptions & {
  kind: ConnectedSyncKind
  repoId?: number | null
  siteId?: never
  reprocessOnly?: boolean
}

type EnqueueResult = { id: number; status: KbSyncJobStatus; created: boolean }

/**
 * Enqueue a sync for a source, or return the job already in flight for it.
 * The `kb_sync_jobs_one_active` partial unique index makes the INSERT a no-op
 * when a queued-or-running job already exists for this (org, kind, repo) — so a
 * double-click, or GitHub retrying a push delivery, never starts a second
 * concurrent sync of the same source.
 *
 * `cooldownMs` delays a new job until that long after the source's previous
 * run finished, so a stream of triggers does not re-embed back to back.
 * `rerunIfRunning` records a trigger that lands while a run is in progress:
 * finishing that run queues exactly one follow-up, so the latest content is
 * still picked up.
 * `pullForward` is for a person pressing "Sync now": a queued job that is
 * still waiting out a cooldown is made due immediately (and the bot is
 * notified) instead of leaving the click to sit until the cooldown ends. It
 * never creates a second active job and never affects the cooldown applied to
 * webhook-driven enqueues.
 */
export async function enqueueKbSyncJob(input: SiteEnqueue): Promise<EnqueueResult | null>
export async function enqueueKbSyncJob(input: SyncEnqueue): Promise<EnqueueResult>
export async function enqueueKbSyncJob(input: SiteEnqueue | SyncEnqueue): Promise<EnqueueResult | null> {
  const repoId = input.repoId ?? null
  const siteId = input.siteId ?? null
  const db = getDb()
  let siteHost: string | null = null
  if (input.kind === 'url_site') {
    const [site] = await db.execute<{ host: string }>(sql`
      SELECT host FROM kb_url_sites
      WHERE id = ${siteId} AND org_id = ${input.orgId} AND status = 'active'
    `)
    if (!site) return null
    siteHost = site.host
  }

  let notBefore: string | null = null
  if (input.cooldownMs && input.cooldownMs > 0) {
    const last = (await db.execute(sql`
      SELECT finished_at::timestamptz AS finished_at FROM kb_sync_jobs
      WHERE org_id = ${input.orgId} AND kind = ${input.kind}
        AND COALESCE(repo_id, 0) = COALESCE(${repoId}, 0)
        AND COALESCE(site_id, 0) = COALESCE(${siteId}, 0)
        AND finished_at IS NOT NULL
      ORDER BY finished_at::timestamptz DESC
      LIMIT 1
    `)) as unknown as { finished_at: string | Date | null }[]
    const finishedAt = last[0]?.finished_at ? new Date(last[0].finished_at).getTime() : null
    if (finishedAt !== null && Number.isFinite(finishedAt)) {
      const due = finishedAt + input.cooldownMs
      if (due > Date.now()) notBefore = new Date(due).toISOString()
    }
  }

  // The active job can finish between the INSERT and the lookup (or start
  // between the lookup and a retry), so the pair is attempted a few times.
  for (let attempt = 0; attempt < 3; attempt++) {
    const inserted = await db.execute<{ id: number; status: KbSyncJobStatus }>(sql`
      INSERT INTO kb_sync_jobs (org_id, kind, repo_id, not_before, reprocess_only, site_id, site_host)
      SELECT ${input.orgId}::integer, ${input.kind}::text, ${repoId}::integer, ${notBefore}::timestamptz,
        ${input.reprocessOnly ?? false}::boolean, ${siteId}::integer, ${siteHost}::text
      WHERE ${siteId}::integer IS NULL OR EXISTS (
        SELECT 1 FROM kb_url_sites
        WHERE id = ${siteId} AND org_id = ${input.orgId} AND host = ${siteHost} AND status = 'active'
        FOR SHARE
      )
      ON CONFLICT DO NOTHING
      RETURNING id, status
    `)
    if (inserted[0]) return { id: inserted[0].id, status: inserted[0].status, created: true }

    const existing = (await db.execute(sql`
      SELECT id, status, reprocess_only FROM kb_sync_jobs
      WHERE org_id = ${input.orgId}
        AND kind = ${input.kind}
        AND COALESCE(repo_id, 0) = COALESCE(${repoId}, 0)
        AND COALESCE(site_id, 0) = COALESCE(${siteId}, 0)
        AND status IN ('queued', 'running')
      ORDER BY created_at DESC
      LIMIT 1
    `)) as unknown as { id: number; status: KbSyncJobStatus; reprocess_only?: boolean }[]
    const active = existing[0]
    if (!active) continue

    // A push or click while background re-processing waits: that job becomes
    // a full sync, so the change isn't left for later.
    if (active.status === 'queued' && active.reprocess_only && !input.reprocessOnly) {
      const upgraded = (await db.execute(sql`
        UPDATE kb_sync_jobs SET reprocess_only = false
        WHERE id = ${active.id} AND org_id = ${input.orgId} AND status = 'queued'
        RETURNING id
      `)) as unknown as { id: number }[]
      // Claimed while we were upgrading it — go round again.
      if (upgraded.length === 0) continue
    }

    if (active.status === 'running' && input.rerunIfRunning) {
      const marked = (await db.execute(sql`
        UPDATE kb_sync_jobs SET rerun_requested = true
        WHERE id = ${active.id} AND org_id = ${input.orgId} AND status = 'running'
        RETURNING id
      `)) as unknown as { id: number }[]
      // Finished while we were marking it — go round again and insert.
      if (marked.length === 0) continue
    }
    if (active.status === 'queued' && input.pullForward) {
      const pulled = (await db.execute(sql`
        UPDATE kb_sync_jobs SET not_before = now()
        WHERE id = ${active.id} AND org_id = ${input.orgId}
          AND status = 'queued' AND not_before IS NOT NULL AND not_before > now()
        RETURNING id
      `)) as unknown as { id: number }[]
      // The trigger only fires when a row becomes queued, so waking the worker
      // for a job that was already queued is done here, on the same channel.
      if (pulled[0]) await db.execute(sql`SELECT pg_notify('kb_sync_job_queued', ${String(active.id)})`)
    }
    return { id: active.id, status: active.status, created: false }
  }
  // Still contended after every attempt. Same answer for every kind, so a site
  // caller can tell this (`id` 0, try again later) from a null, which only ever
  // means the site is missing or being deleted.
  return { id: 0, status: 'running', created: false }
}

function siteClaimEligibility() {
  return sql`queued.kind = 'url_site'
    AND EXISTS (
      SELECT 1 FROM kb_url_sites s WHERE s.id = queued.site_id AND s.org_id = queued.org_id
        AND (s.status = 'active' OR queued.cancel_requested)
    )
    AND NOT EXISTS (
      SELECT 1 FROM kb_sync_jobs busy
      WHERE busy.kind = 'url_site' AND busy.status = 'running'
        AND (busy.org_id = queued.org_id OR busy.site_host = queued.site_host)
    )`
}

/** Claim a due job and advance its lease token. Site claims serialize only
 * the database decision. The worker runs after the transaction commits.
 */
export async function claimNextKbSyncJob(lane: KbSyncLane = 'sync'): Promise<KbSyncJob | null> {
  const db = getDb()
  const eligible = lane === 'site' ? siteClaimEligibility() : sql`queued.kind <> 'url_site'`
  const claim = async (executor: Pick<typeof db, 'execute'>) => {
    const rows = await executor.execute<KbSyncJob & Record<string, unknown>>(sql`
      UPDATE kb_sync_jobs SET
        status = 'running',
        started_at = now(),
        heartbeat_at = now(),
        attempts = attempts + 1,
        detail = CASE WHEN kind = 'url_site' THEN NULL ELSE detail END
      WHERE id = (
        SELECT id FROM kb_sync_jobs queued
        WHERE status = 'queued' AND (not_before IS NULL OR not_before <= now())
          AND ${eligible}
        ORDER BY reprocess_only, queued_at, id
        LIMIT 1
        FOR UPDATE SKIP LOCKED
      )
      RETURNING *
    `)
    return rows[0] ?? null
  }

  if (lane === 'sync') return claim(db)
  return db.transaction(async (tx) => {
    // Read eligibility in a fresh statement after taking the lock, so the
    // previous claim's committed running row is visible.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${SITE_CLAIM_LOCK}::bigint)`)
    return claim(tx)
  }, { isolationLevel: 'read committed' })
}

/** Earliest eligible work. Jobs held by another running site job wake when
 * that job releases its slot, via the queue notification.
 */
export async function nextDueKbSyncJobAt(lane: KbSyncLane): Promise<Date | null> {
  const eligible = lane === 'site' ? siteClaimEligibility() : sql`queued.kind <> 'url_site'`
  const [row] = await getDb().execute<{ due: string | Date | null }>(sql`
    SELECT min(COALESCE(not_before, now())) AS due FROM kb_sync_jobs queued
    WHERE status = 'queued' AND ${eligible}
  `)
  return row?.due == null ? null : new Date(row.due)
}

export async function requeueKbSyncJob(
  id: number,
  attempt: number,
  opts: { notBefore?: Date; madeProgress: boolean; waiting?: boolean; detail?: string },
): Promise<boolean> {
  const idleSlices = sql`CASE
    WHEN ${opts.madeProgress} THEN 0
    WHEN ${opts.waiting ?? false} OR cancel_requested THEN idle_slices
    ELSE idle_slices + 1 END`
  const exhausted = sql`NOT cancel_requested AND NOT ${opts.waiting ?? false} AND (${idleSlices}) >= ${SITE_IDLE_SLICE_LIMIT}`
  const rows = await getDb().execute<{ id: number }>(sql`
    UPDATE kb_sync_jobs SET
      status = CASE WHEN ${exhausted} THEN 'failed' ELSE 'queued' END,
      detail = CASE WHEN ${exhausted} THEN 'Site import did not make progress' ELSE COALESCE(${opts.detail ?? null}::text, detail) END,
      finished_at = CASE WHEN ${exhausted} THEN now()::text ELSE NULL END,
      queued_at = now(),
      not_before = CASE WHEN cancel_requested THEN now() ELSE COALESCE(${opts.notBefore?.toISOString() ?? null}::timestamptz, now()) END,
      stalls = 0,
      idle_slices = ${idleSlices}
    WHERE id = ${id} AND kind = 'url_site' AND status = 'running' AND attempts = ${attempt}
    RETURNING id
  `)
  return rows.length > 0
}

/** The queued or running import for a site, if any. */
export async function findActiveSiteJob(orgId: number, siteId: number): Promise<{ id: number; status: KbSyncJobStatus } | null> {
  const [row] = await getDb().execute<{ id: number; status: KbSyncJobStatus }>(sql`
    SELECT id, status FROM kb_sync_jobs
    WHERE org_id = ${orgId} AND site_id = ${siteId} AND kind = 'url_site' AND status IN ('queued', 'running')
    ORDER BY created_at DESC
    LIMIT 1
  `)
  return row ?? null
}

export async function requestCancelKbSyncJob(
  orgId: number,
  siteId: number,
): Promise<'cancelled' | 'requested' | 'not_active'> {
  const [row] = await getDb().execute<{ status: KbSyncJobStatus }>(sql`
    WITH active AS (
      SELECT id, status FROM kb_sync_jobs
      WHERE org_id = ${orgId} AND site_id = ${siteId} AND kind = 'url_site' AND status IN ('queued', 'running')
      FOR UPDATE
    ), decision AS (
      SELECT id, status = 'queued' AND NOT EXISTS (
        SELECT 1 FROM kb_url_batches WHERE site_id = ${siteId} AND status IN ('reserved', 'running')
      ) AND NOT EXISTS (
        SELECT 1 FROM kb_url_sites WHERE id = ${siteId} AND status = 'deleting'
      ) AS stop_now FROM active
    ), updated AS (
      UPDATE kb_sync_jobs j SET
        status = CASE WHEN d.stop_now THEN 'cancelled' ELSE j.status END,
        cancel_requested = true,
        not_before = CASE WHEN j.status = 'queued' THEN now() ELSE j.not_before END,
        detail = CASE WHEN d.stop_now THEN 'Import stopped before it started' ELSE j.detail END,
        finished_at = CASE WHEN d.stop_now THEN now()::text ELSE j.finished_at END
      FROM decision d WHERE j.id = d.id
      RETURNING j.id, j.status
    )
    SELECT status, pg_notify('kb_sync_job_queued', id::text) FROM updated
  `)
  return row?.status === 'cancelled' ? 'cancelled' : row ? 'requested' : 'not_active'
}

export async function isKbSyncCancelRequested(id: number): Promise<boolean> {
  const [row] = await getDb().execute<{ cancel_requested: boolean }>(sql`
    SELECT cancel_requested FROM kb_sync_jobs WHERE id = ${id} AND kind = 'url_site'
  `)
  return row?.cancel_requested ?? false
}

export async function getKbSyncJob(id: number): Promise<KbSyncJob | null> {
  const rows = (await getDb().execute(sql`
    SELECT * FROM kb_sync_jobs WHERE id = ${id} LIMIT 1
  `)) as unknown as KbSyncJob[]
  return rows[0] ?? null
}

/**
 * Update a running job's progress counters and heartbeat. Scoped to
 * `status = 'running'` and to the claimed attempt, so a late write from a
 * worker whose job was reclaimed or finished cannot touch the row. Returns
 * false when no row matched — the caller no longer owns the job and should
 * stop.
 */
export async function updateKbSyncJobProgress(
  id: number,
  attempt: number,
  progress: number,
  total: number,
  currentItem?: string | null,
): Promise<boolean> {
  const rows = (await getDb().execute(sql`
    UPDATE kb_sync_jobs SET
      progress = ${progress},
      total = ${total},
      current_item = ${currentItem ?? null},
      heartbeat_at = now()
    WHERE id = ${id} AND status = 'running' AND attempts = ${attempt}
    RETURNING id
  `)) as unknown as { id: number }[]
  return rows.length > 0
}

/**
 * Keep a running job's lease alive between progress writes (a single slow
 * page or file can outlast the reclaim window). Returns false when the caller
 * no longer owns the job.
 */
export async function heartbeatKbSyncJob(id: number, attempt: number): Promise<boolean> {
  const rows = (await getDb().execute(sql`
    UPDATE kb_sync_jobs SET heartbeat_at = now()
    WHERE id = ${id} AND status = 'running' AND attempts = ${attempt}
    RETURNING id
  `)) as unknown as { id: number }[]
  return rows.length > 0
}

/**
 * Record the outcome of a claimed job. Conditional on the job still being
 * `running` at this attempt, so a worker that lost its lease cannot overwrite
 * a reclaimed or newer run; returns false in that case. If another trigger
 * arrived during the run (`rerun_requested`), one follow-up job is queued,
 * delayed by `followUpDelayMs`, in the same transaction.
 */
export async function finishKbSyncJob(
  id: number,
  attempt: number,
  input: { status: 'succeeded' | 'failed' | 'cancelled'; detail?: string | null; syncedCount?: number },
  followUpDelayMs = 0,
): Promise<boolean> {
  return getDb().transaction(async (tx) => {
    const done = (await tx.execute(sql`
      UPDATE kb_sync_jobs SET
        status = ${input.status},
        detail = ${input.detail ?? null},
        synced_count = ${input.syncedCount ?? 0},
        finished_at = now()
      WHERE id = ${id} AND status = 'running' AND attempts = ${attempt}
      RETURNING org_id, kind, repo_id, site_id, site_host, rerun_requested
    `)) as unknown as { org_id: number; kind: KbSyncJobKind; repo_id: number | null; site_id: number | null; site_host: string | null; rerun_requested: boolean }[]
    const row = done[0]
    if (!row) return false
    if (row.rerun_requested && input.status !== 'cancelled') {
      const notBefore = new Date(Date.now() + Math.max(0, followUpDelayMs)).toISOString()
      await tx.execute(sql`
        INSERT INTO kb_sync_jobs (org_id, kind, repo_id, not_before, site_id, site_host)
        VALUES (${row.org_id}, ${row.kind}, ${row.repo_id}, ${notBefore}::timestamptz, ${row.site_id ?? null}, ${row.site_host ?? null})
        ON CONFLICT DO NOTHING
      `)
    }
    return true
  })
}

/**
 * Recover jobs stranded in `running` — judged by the last heartbeat, not the
 * start time, so a long sync that is still reporting is left alone. The worker crashed, the request timed
 * out, the bot was redeployed mid-sync. Back to `queued` for another attempt,
 * or `failed` once it has burned through `maxAttempts`.
 */
export async function reclaimStuckKbSyncJobs(thresholdMs: number, maxAttempts: number, lane?: KbSyncLane): Promise<number> {
  const exhausted = sql`(CASE WHEN kind = 'url_site' THEN stalls + 1 ELSE attempts END) >= ${maxAttempts}`
  const target = lane === undefined ? sql`true` : lane === 'site' ? sql`kind = 'url_site'` : sql`kind <> 'url_site'`
  const rows = (await getDb().execute(sql`
    UPDATE kb_sync_jobs SET
      status = CASE WHEN ${exhausted} THEN 'failed' ELSE 'queued' END,
      detail = CASE WHEN ${exhausted} THEN 'Sync did not finish after repeated attempts' ELSE detail END,
      finished_at = CASE WHEN ${exhausted} THEN now()::text ELSE finished_at END,
      -- Only site jobs go to the back of the line when taken back; the other
      -- lanes keep their place, as they did before queued_at existed.
      queued_at = CASE WHEN kind = 'url_site' THEN now() ELSE queued_at END,
      stalls = CASE WHEN kind = 'url_site' THEN stalls + 1 ELSE stalls END
    WHERE status = 'running' AND ${target}
      AND COALESCE(heartbeat_at, started_at::timestamptz) < now() - (${thresholdMs}::double precision * interval '1 millisecond')
    RETURNING id
  `)) as unknown as { id: number }[]
  return rows.length
}

/** Latest job for a source — powers the KB page's status poll. */
export async function getLatestKbSyncJob(
  orgId: number,
  kind: KbSyncJobKind,
  repoId?: number | null,
  siteId?: number | null,
): Promise<KbSyncJob | null> {
  const rows = (await getDb().execute(sql`
    SELECT * FROM kb_sync_jobs
    WHERE org_id = ${orgId} AND kind = ${kind}
      AND COALESCE(repo_id, 0) = COALESCE(${repoId ?? null}, 0)
      AND ${siteId == null ? sql`site_id IS NULL` : sql`site_id = ${siteId}`}
    ORDER BY created_at DESC, id DESC
    LIMIT 1
  `)) as unknown as KbSyncJob[]
  return rows[0] ?? null
}

/**
 * Throws KbSyncLeaseLostError unless job `id` is still running under this
 * worker's claim (`attempt`). Called inside each file's write transaction,
 * holding the job row, so a worker whose job was taken over never commits a
 * file the newer run may already have written.
 */
export async function assertKbSyncJobOwned(tx: Tx, id: number, attempt: number): Promise<void> {
  const rows = (await tx.execute(sql`
    SELECT id FROM kb_sync_jobs
    WHERE id = ${id} AND attempts = ${attempt} AND status = 'running'
    FOR SHARE
  `)) as unknown as { id: number }[]
  if (rows.length === 0) throw new KbSyncLeaseLostError(id)
}
