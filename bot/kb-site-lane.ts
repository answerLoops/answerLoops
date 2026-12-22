import {
  claimNextKbSyncJob,
  heartbeatKbSyncJob,
  nextDueKbSyncJobAt,
  reclaimStuckKbSyncJobs,
  requeueKbSyncJob,
  type KbSyncJob,
} from '@/lib/db/queries/kb-sync-jobs'
import { logger } from '@/lib/logger'

const SAFETY_SWEEP_MS = 5 * 60_000
// A running job that has not heartbeated for this long is taken back. Every
// claimed job heartbeats each HEARTBEAT_INTERVAL_MS while its slice runs, so
// this has to stay well above that interval and above nothing else: a slice may
// run for RUN_TIMEOUT_MS as long as it keeps heartbeating.
const RECLAIM_AFTER_MS = 5 * 60_000
const HEARTBEAT_INTERVAL_MS = 30_000
const RUN_TIMEOUT_MS = 6 * 60_000
// How long stop() waits for aborted slices to finish before it hands their
// claims back.
const SHUTDOWN_GRACE_MS = 10_000
const STALL_LIMIT = 3
// A slice that fails or times out (the app is restarting, the network dropped,
// the scraping service is down) is retried after a wait that doubles with each
// idle slice in a row. Ten idle slices end the job, so an outage has to last
// about half an hour before an import gives up.
const SLICE_RETRY_BASE_MS = 30_000
const SLICE_RETRY_MAX_MS = 5 * 60_000

const DEFAULT_WORKERS = 2

/** An unset or blank KB_SITE_IMPORT_WORKERS (compose files often leave `NAME=`) means the default. */
function siteWorkersFromEnv(): number {
  const raw = process.env.KB_SITE_IMPORT_WORKERS?.trim()
  return raw ? Number(raw) : DEFAULT_WORKERS
}

export type KbSiteSliceProcessor = (job: KbSyncJob, signal: AbortSignal) => Promise<void>

/** Start a site lane with a registered slice processor. The queue stores
 * leases and timestamps across restarts; this runner owns its current claims.
 */
export function startKbSiteLane({
  run,
  workers = siteWorkersFromEnv(),
}: {
  run: KbSiteSliceProcessor
  workers?: number
}): { trigger: () => void; stop: () => Promise<void> } {
  if (!Number.isSafeInteger(workers) || workers < 1) throw new RangeError('KB_SITE_IMPORT_WORKERS must be a positive integer')
  const shutdown = new AbortController()
  const inFlight = new Map<number, { job: KbSyncJob; done: Promise<void> }>()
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

  // Runs one slice. The job stays heartbeated while it runs, and a heartbeat
  // that finds the lease gone aborts the slice. A slice that throws or runs out
  // of time is handed back as an idle slice instead of sitting `running`, which
  // would hold the workspace's and the host's site slot until reclaim. The
  // hand-back waits before the next try, so a short outage is not burned
  // through in seconds. Handing back is fenced on this claim's attempt, so it
  // does nothing when the processor already requeued or finished the job.
  const runJob = async (job: KbSyncJob) => {
    const lease = new AbortController()
    const timeout = new AbortController()
    const timeoutTimer = setTimeout(() => timeout.abort(), RUN_TIMEOUT_MS)
    const heartbeat = setInterval(() => {
      heartbeatKbSyncJob(job.id, job.attempts).then(
        (held) => { if (!held) lease.abort() },
        (error) => logger.warn('site lane heartbeat failed', { jobId: job.id, error }),
      )
    }, HEARTBEAT_INTERVAL_MS)
    let failed = false
    try {
      await run(job, AbortSignal.any([shutdown.signal, lease.signal, timeout.signal]))
    } catch (error) {
      failed = !shutdown.signal.aborted && !lease.signal.aborted
      if (!shutdown.signal.aborted) logger.warn('site lane could not run job', { jobId: job.id, error })
    } finally {
      clearInterval(heartbeat)
      clearTimeout(timeoutTimer)
    }
    if ((failed || timeout.signal.aborted) && !shutdown.signal.aborted && !lease.signal.aborted) {
      try {
        const wait = Math.min(SLICE_RETRY_BASE_MS * 2 ** Math.min(job.idle_slices, 10), SLICE_RETRY_MAX_MS)
        await requeueKbSyncJob(job.id, job.attempts, { madeProgress: false, notBefore: new Date(Date.now() + wait) })
      } catch (error) {
        logger.warn('site lane could not hand back job', { jobId: job.id, error })
      }
    }
  }

  const start = (job: KbSyncJob) => {
    const done = runJob(job).finally(() => {
      inFlight.delete(job.id)
      trigger()
    })
    inFlight.set(job.id, { job, done })
  }

  const fillSlots = async () => {
    try {
      await reclaimStuckKbSyncJobs(RECLAIM_AFTER_MS, STALL_LIMIT, 'site')
      while (inFlight.size < workers && !shutdown.signal.aborted) {
        const job = await claimNextKbSyncJob('site')
        if (!job) break
        if (shutdown.signal.aborted) {
          await release(job)
          return
        }
        start(job)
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
        stopping = (async () => {
          // Aborted slices get a short grace period to stop writing before
          // their claims go back to the queue, so another worker never starts
          // a job whose previous slice is still running.
          let grace: ReturnType<typeof setTimeout> | undefined
          await Promise.race([
            Promise.allSettled(owned.map((o) => o.done)),
            new Promise<void>((resolve) => { grace = setTimeout(resolve, SHUTDOWN_GRACE_MS) }),
          ])
          clearTimeout(grace)
          await Promise.all([sweep, ...owned.map((o) => release(o.job))])
        })()
      }
      return stopping
    },
  }
}
