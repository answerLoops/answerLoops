'use client'

// Client-side helpers for enqueuing and polling a KB sync job. Shared between
// the Knowledge Base page and any settings card that offers its own "Sync
// now" button, so both stay wired to the same queue-based sync contract
// instead of drifting (the Notion settings card used to assume the old
// synchronous { synced, truncated } response shape and call the enqueue
// route with GET, both stale since sync moved to a background job).

export interface KbSyncJobStatus {
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled'
  detail: string | null
  syncedCount: number
  progress: number
  total: number
  currentItem: string | null
}

// How often the job is checked while it waits for a worker, and while it runs.
// A running job is checked more often so the count keeps up with the server.
const QUEUED_POLL_MS = 2500
const RUNNING_POLL_MS = 1000
// Longest pause between two numbers when counting through a gap.
const MAX_COUNT_STEP_MS = 250

function truncateTitle(title: string, max = 40): string {
  return title.length > max ? `${title.slice(0, max - 1)}…` : title
}

interface KbSyncResult {
  ok: boolean
  detail: string
  syncedCount: number
  cancelled?: boolean
}

// Poll a queued/running KB sync job to completion. `statusQuery` is the full
// /api/kb/sync-jobs?... URL for the source. `onLabel` updates the button
// text. `isCancelled`, checked before every fetch and before every scheduled
// retry, lets a caller stop the loop early — the poll otherwise runs
// unconditionally until the job reaches a terminal status or the 15-minute
// timeout, with no way to abort it from outside (an unmounted component, or
// a source the user just disconnected, would poll forever without this).
export function pollKbSyncJob(
  statusQuery: string,
  onLabel: (label: string) => void,
  isCancelled?: () => boolean,
): Promise<KbSyncResult> {
  return new Promise((resolve) => {
    const startedAt = Date.now()
    // The count on screen. The server reports progress in jumps (whatever it
    // had written when the poll landed), so a gap is counted through one at a
    // time rather than shown as a leap.
    let shown: number | null = null
    let counting: ReturnType<typeof setTimeout>[] = []
    const stopCounting = () => {
      counting.forEach(clearTimeout)
      counting = []
    }
    const finish = (result: KbSyncResult) => {
      stopCounting()
      resolve(result)
    }
    const label = (job: KbSyncJobStatus, count: number) =>
      onLabel(
        `${job.currentItem ? `Syncing: ${truncateTitle(job.currentItem)}` : 'Syncing…'}${job.total > 0 ? ` (${count}/${job.total})` : ''}`
      )
    const showRunning = (job: KbSyncJobStatus) => {
      stopCounting()
      const target = job.total > 0 ? Math.min(job.progress, job.total) : 0
      if (shown === null || target <= shown) {
        shown = target
        label(job, target)
        return
      }
      const from = shown
      const gap = Math.min(MAX_COUNT_STEP_MS, Math.floor(RUNNING_POLL_MS / (target - from)))
      for (let n = from + 1; n <= target; n++) {
        counting.push(setTimeout(() => {
          shown = n
          label(job, n)
        }, gap * (n - from - 1)))
      }
    }
    const scheduleRetry = (delay = QUEUED_POLL_MS) => {
      if (isCancelled?.()) {
        finish({ ok: false, detail: 'Sync polling stopped.', syncedCount: 0 })
        return
      }
      setTimeout(tick, delay)
    }
    const tick = async () => {
      if (isCancelled?.()) {
        finish({ ok: false, detail: 'Sync polling stopped.', syncedCount: 0 })
        return
      }
      if (Date.now() - startedAt > 15 * 60 * 1000) {
        finish({ ok: false, detail: 'Sync is taking longer than expected — check back shortly.', syncedCount: 0 })
        return
      }
      let job: KbSyncJobStatus | null = null
      try {
        job = await fetch(statusQuery).then((r) => (r.ok ? r.json() : null))
      } catch {
        scheduleRetry()
        return
      }
      if (!job || job.status === 'queued') {
        onLabel('Queued…')
        scheduleRetry()
      } else if (job.status === 'running') {
        showRunning(job)
        scheduleRetry(RUNNING_POLL_MS)
      } else if (job.status === 'cancelled') {
        finish({ ok: true, cancelled: true, detail: job.detail ?? 'Stopped', syncedCount: job.syncedCount ?? 0 })
      } else if (job.status === 'succeeded') {
        finish({ ok: true, detail: job.detail ?? 'Sync complete', syncedCount: job.syncedCount ?? 0 })
      } else {
        finish({ ok: false, detail: job.detail ?? 'Sync failed', syncedCount: 0 })
      }
    }
    tick()
  })
}

// Enqueue a sync and poll it to completion.
export async function runKbSync(
  enqueueUrl: string,
  statusQuery: string,
  onLabel: (label: string) => void,
  isCancelled?: () => boolean,
): Promise<KbSyncResult> {
  let res: Response
  try {
    res = await fetch(enqueueUrl, { method: 'POST' })
  } catch {
    return { ok: false, detail: 'Could not reach the server.', syncedCount: 0 }
  }
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string }
    return { ok: false, detail: body.error ?? 'Could not queue the sync.', syncedCount: 0 }
  }
  onLabel('Queued…')
  return pollKbSyncJob(statusQuery, onLabel, isCancelled)
}
