import {
  claimNextKbSyncJob,
  nextDueKbSyncJobAt,
  reclaimStuckKbSyncJobs,
  requeueKbSyncJob,
  type KbSyncJob,
} from '@/lib/db/queries/kb-sync-jobs'
import { logger } from '@/lib/logger'

const SAFETY_SWEEP_MS = 5 * 60_000
const RUN_TIMEOUT_MS = 6 * 60_000
const STALL_LIMIT = 3

export type KbSiteSliceProcessor = (job: KbSyncJob, signal: AbortSignal) => Promise<void>

/** Start a site lane with a registered slice processor. The queue stores
 * leases and timestamps across restarts; this runner owns its current claims.
 */
export function startKbSiteLane({
  run,
  workers = Number(process.env.KB_SITE_IMPORT_WORKERS ?? 2),
}: {
  run: KbSiteSliceProcessor
  workers?: number
}): { trigger: () => void; stop: () => Promise<void> } {
  if (!Number.isSafeInteger(workers) || workers < 1) throw new RangeError('KB_SITE_IMPORT_WORKERS must be a positive integer')
  const shutdown = new AbortController()
  const inFlight = new Map<number, KbSyncJob>()
  let sweep: Promise<void> | undefined
  let stopping: Promise<void> | undefined
  let pending = false
  let timer: ReturnType<typeof setTimeout> | undefined

  const release = async (job: KbSyncJob) => {
    try {
      await requeueKbSyncJob(job.id, job.attempts, { madeProgress: false, waiting: true })
    } catch (error) {
      logger.warn('site lane could not release job', { jobId: job.id, error })
    }
  }

  const runJob = async (job: KbSyncJob) => {
    try {
      await run(job, AbortSignal.any([shutdown.signal, AbortSignal.timeout(RUN_TIMEOUT_MS)]))
    } catch (error) {
      if (!shutdown.signal.aborted) logger.warn('site lane could not run job', { jobId: job.id, error })
    } finally {
      inFlight.delete(job.id)
      trigger()
    }
  }

  const fillSlots = async () => {
    try {
      await reclaimStuckKbSyncJobs(SAFETY_SWEEP_MS, STALL_LIMIT, 'site')
      while (inFlight.size < workers && !shutdown.signal.aborted) {
        const job = await claimNextKbSyncJob('site')
        if (!job) break
        if (shutdown.signal.aborted) {
          await release(job)
          return
        }
        inFlight.set(job.id, job)
        void runJob(job)
      }
      if (!shutdown.signal.aborted && !pending && inFlight.size < workers) {
        const due = await nextDueKbSyncJobAt('site')
        if (due && !shutdown.signal.aborted) {
          timer = setTimeout(trigger, Math.max(250, Math.min(due.getTime() - Date.now(), SAFETY_SWEEP_MS)))
        }
      }
    } catch (error) {
      logger.warn('site lane sweep failed', { error })
    }
  }

  function trigger() {
    if (shutdown.signal.aborted) return
    if (sweep) {
      pending = true
      return
    }
    clearTimeout(timer)
    sweep = fillSlots().finally(() => {
      sweep = undefined
      if (pending) {
        pending = false
        trigger()
      }
    })
  }

  const safety = setInterval(trigger, SAFETY_SWEEP_MS)
  trigger()
  return {
    trigger,
    stop() {
      if (!stopping) {
        const owned = [...inFlight.values()]
        shutdown.abort()
        clearTimeout(timer)
        clearInterval(safety)
        stopping = Promise.all([sweep, ...owned.map(release)]).then(() => {})
      }
      return stopping
    },
  }
}
