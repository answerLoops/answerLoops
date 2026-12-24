import { z } from 'zod'
import {
  assertKbSyncJobOwned,
  getKbSyncJob,
  finishKbSyncJob,
  heartbeatKbSyncJob,
  updateKbSyncJobProgress,
} from '@/lib/db/queries/kb-sync-jobs'
import { KbSyncUserError, KbSyncLeaseLostError, KB_SYNC_GENERIC_FAILURE, SITE_IMPORT_GENERIC_FAILURE } from '@/lib/kb-sync/errors'
import { isScrapeTemporarilyUnavailable } from '@/lib/ingest/scrape-errors'
import { ArticleCapReachedError } from '@/lib/db/queries/kb-article-cap'
import { throttleProgress } from '@/lib/kb-sync/progress'
import { getRepoById } from '@/lib/db/queries/github'
import { syncNotionToKB } from '@/lib/notion/kb-sync'
import { syncRepoToKB, syncDiscussionsToKB, describeRepoSync, repoSyncChanged } from '@/lib/github/kb-sync'
import { runCanaries } from '@/lib/kb/canary-runner'
import { canarySummaryLine } from '@/lib/kb/canary'
import { NoAIProviderConfiguredError } from '@/lib/ai/models'
import { aiUnavailableMessage } from '@/lib/ai/errors'
import { isPlatformBotRequest } from '@/lib/http/bearer-auth'
import { runSiteSlice } from '@/lib/ingest/site/run-slice'
import { logger } from '@/lib/logger'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const MOD = 'api/kb/sync-jobs/run'

// How often a running job refreshes its heartbeat between progress writes. Well
// inside the sweep's reclaim window, so a slow page or file never looks stale.
const HEARTBEAT_INTERVAL_MS = 30_000

// Wait before the follow-up run a trigger-during-run asks for.
const FOLLOW_UP_DELAY_MS = 2 * 60 * 1000

const RunSchema = z.object({ jobId: z.number() })

// Called only by the bot process's KB-sync sweep (bot/index.ts) — never by a
// webhook or a browser. Authenticated with the platform-wide BOT_SECRET, the
// same pattern as app/api/ingest/retry-stuck. The sweep has already claimed
// the job (status → running) before it POSTs here; this route does the work
// awaited and records the outcome.
export async function POST(request: Request) {
  if (!isPlatformBotRequest(request)) {
    return new Response('Unauthorized', { status: 401 })
  }

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return Response.json({ error: 'Invalid JSON' }, { status: 400 })
  }
  const parsed = RunSchema.safeParse(body)
  if (!parsed.success) return Response.json({ error: parsed.error.flatten() }, { status: 400 })

  const job = await getKbSyncJob(parsed.data.jobId)
  if (!job) return Response.json({ ok: true, ran: false, reason: 'not found' })
  if (job.status !== 'running') {
    // Reclaimed, already finished, or claimed by another worker — nothing to do.
    return Response.json({ ok: true, ran: false, reason: job.status })
  }

  // Website imports run in their own lane and report their own progress; they
  // never go through the sync loop below.
  if (job.kind === 'url_site') return runSiteJob(job.id, job.attempts, request.signal)

  // The attempt number identifies this worker's claim. Every write below is
  // conditional on it, so a worker whose job was reclaimed cannot overwrite
  // the newer run.
  const jobId = job.id
  const attempt = job.attempts

  // Progress writes are throttled and not awaited, so a slow write never
  // stalls the sync loop. A write that matches no row means the lease is gone;
  // the next progress call from the sync throws and the sync unwinds.
  let leaseLost = false
  const noteWrite = (p: Promise<boolean>) => {
    p.then((owned) => { if (!owned) leaseLost = true }).catch((err) => {
      logger.warn('kb sync progress write failed', { module: MOD, jobId, error: err })
    })
  }
  const throttled = throttleProgress((done, total, item) => {
    noteWrite(updateKbSyncJobProgress(jobId, attempt, done, total, item))
  })
  const progress = (done: number, total: number, item?: string) => {
    if (leaseLost) throw new KbSyncLeaseLostError(jobId)
    throttled(done, total, item)
  }
  const heartbeat = setInterval(() => noteWrite(heartbeatKbSyncJob(jobId, attempt)), HEARTBEAT_INTERVAL_MS)

  try {
    let syncedCount = 0
    let detail = ''
    // Whether this run changed what the knowledge base holds; only then are
    // the workspace's canary questions re-checked.
    let changed = false

    if (job.kind === 'notion') {
      const res = await syncNotionToKB(job.org_id, { onProgress: progress })
      syncedCount = res.synced
      changed = res.changed
      const notes: string[] = []
      if (res.truncated) notes.push('the knowledge-base article cap was hit')
      if (res.pagesCapped) notes.push('the page limit was hit')
      if (res.databasesCapped) notes.push('the database limit was hit')
      if (!res.changed && (res.pagesCapped || res.databasesCapped)) {
        detail = 'Notion lists more pages or databases than one sync can read, so the existing articles were kept and nothing was replaced'
      } else {
        detail = notes.length
          ? `Synced ${res.synced} chunks from Notion — ${notes.join(' and ')}, some content was skipped`
          : `Synced ${res.synced} chunks from Notion`
      }
    } else if (job.kind === 'github_repo') {
      if (!job.repo_id) throw new Error('github_repo job has no repo_id')
      const repo = await getRepoById(job.repo_id, job.org_id)
      if (!repo) throw new KbSyncUserError('That repository is no longer connected — reconnect it and sync again.')
      // Every file write checks this worker still owns the job, so a run that
      // was taken over never commits a file the newer run may have written.
      if (job.reprocess_only) {
        // Background re-processing under new cleanup rules: docs only, and
        // never the Discussions rebuild, which would re-embed every answer.
        const docs = await syncRepoToKB(repo.id, repo.owner, repo.repo, repo.installation_id, job.org_id, repo.kb_paths, {
          onProgress: (d, t, item) => progress(d, t, item),
          reprocessOnly: job.reprocess_only,
          guard: (tx) => assertKbSyncJobOwned(tx, jobId, attempt),
        })
        syncedCount = docs.chunks
        changed = repoSyncChanged(docs.result)
        detail = describeRepoSync(docs.result, null)
      } else {
        // Sequential: both paths read-modify-write the repo's kbChunkCount.
        // Discussion progress is offset past the repo-files total so the KB
        // page's bar keeps climbing across the two phases.
        let filesTotal = 0
        const docs = await syncRepoToKB(repo.id, repo.owner, repo.repo, repo.installation_id, job.org_id, repo.kb_paths, {
          onProgress: (d, t, item) => { filesTotal = t; progress(d, t, item) },
          guard: (tx) => assertKbSyncJobOwned(tx, jobId, attempt),
        })
        const discussions = await syncDiscussionsToKB(repo.id, repo.owner, repo.repo, repo.installation_id, job.org_id, {
          onProgress: (d, t) => progress(filesTotal + d, filesTotal + t),
        })
        syncedCount = docs.chunks + discussions
        // The Discussions pass rebuilds its articles every run.
        changed = repoSyncChanged(docs.result) || discussions > 0
        detail = describeRepoSync(docs.result, discussions)
      }
    } else {
      throw new Error(`unknown kb sync job kind: ${job.kind}`)
    }

    if (leaseLost) throw new KbSyncLeaseLostError(jobId)
    // The new content is live, and the job is still ours (the heartbeat keeps
    // running), so the canaries check what customers now get, and their result
    // joins the sync's one-line summary. runCanaries never throws, so the sync
    // is recorded as it went whatever happens here.
    if (changed) {
      const canaryLine = canarySummaryLine(await runCanaries(job.org_id, { trigger: 'sync', syncJobId: jobId }))
      if (canaryLine) detail = `${detail}. ${canaryLine}`
    }
    if (leaseLost) throw new KbSyncLeaseLostError(jobId)
    const recorded = await finishKbSyncJob(jobId, attempt, { status: 'succeeded', detail, syncedCount }, FOLLOW_UP_DELAY_MS)
    if (!recorded) {
      logger.warn('kb sync job result discarded — job no longer owned', { module: MOD, jobId, kind: job.kind })
      return Response.json({ ok: true, ran: true, superseded: true })
    }
    logger.info('kb sync job done', { module: MOD, jobId, kind: job.kind, syncedCount })
    return Response.json({ ok: true, ran: true, syncedCount })
  } catch (err) {
    if (err instanceof KbSyncLeaseLostError) {
      // Another worker owns the job now; it records the outcome.
      logger.warn('kb sync stopped — job no longer owned', { module: MOD, jobId, kind: job.kind })
      return Response.json({ ok: true, ran: true, superseded: true })
    }
    // The real error stays in the server log; the job row only ever holds
    // text written for the workspace owner.
    const message = userFacingFailure(err)
    await finishKbSyncJob(jobId, attempt, { status: 'failed', detail: message }, FOLLOW_UP_DELAY_MS)
    logger.error('kb sync job failed', { module: MOD, jobId, kind: job.kind, error: err })
    // 200 on purpose — the job is recorded as failed; a 500 would just make
    // the bot retry this POST for a job that is already terminal.
    return Response.json({ ok: true, ran: true, failed: true })
  } finally {
    clearInterval(heartbeat)
  }
}

async function runSiteJob(jobId: number, attempt: number, signal: AbortSignal): Promise<Response> {
  try {
    const result = await runSiteSlice(jobId, { signal })
    return Response.json({ ok: true, ran: true, done: result.done, cancelled: result.cancelled, syncedCount: result.created })
  } catch (err) {
    if (err instanceof KbSyncLeaseLostError) {
      logger.warn('site import stopped — job no longer owned', { module: MOD, jobId })
      return Response.json({ ok: true, ran: true, superseded: true })
    }
    // The scraping service being unavailable is not the workspace's fault and
    // usually passes: answer with an error so the bot hands the job back and
    // tries again after a wait, instead of failing the import for good.
    if (isScrapeTemporarilyUnavailable(err)) {
      logger.warn('site import paused — scraping service unavailable', { module: MOD, jobId })
      return Response.json({ ok: false, retry: true }, { status: 503 })
    }
    // The real error stays in the server log; the job row only holds text written for the workspace owner.
    await finishKbSyncJob(jobId, attempt, { status: 'failed', detail: userFacingFailure(err, SITE_IMPORT_GENERIC_FAILURE) })
    logger.error('site import failed', { module: MOD, jobId, error: err })
    return Response.json({ ok: true, ran: true, failed: true })
  }
}

function userFacingFailure(err: unknown, fallback: string = KB_SYNC_GENERIC_FAILURE): string {
  if (err instanceof ArticleCapReachedError) return 'The knowledge base is full. Delete some articles and try syncing again.'
  if (err instanceof NoAIProviderConfiguredError) {
    return aiUnavailableMessage(err, 'No AI provider is set up for this workspace — add one in Settings → AI Model, then sync again.')
  }
  if (err instanceof KbSyncUserError) return err.message
  return fallback
}
