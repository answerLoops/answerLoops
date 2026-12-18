import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { startKbSiteLane } from '../../bot/kb-site-lane'
import type { KbSyncJob } from '@/lib/db/queries/kb-sync-jobs'

const h = vi.hoisted(() => ({
  claimNextKbSyncJob: vi.fn(),
  nextDueKbSyncJobAt: vi.fn(),
  reclaimStuckKbSyncJobs: vi.fn(),
  requeueKbSyncJob: vi.fn(),
}))
vi.mock('@/lib/db/queries/kb-sync-jobs', () => h)
vi.mock('@/lib/logger', () => ({ logger: { warn: vi.fn() } }))

const now = new Date('2026-12-18T00:00:00Z')
const job = {
  id: 42,
  org_id: 7,
  kind: 'url_site',
  repo_id: null,
  site_id: 3,
  site_host: 'docs.example.org',
  cancel_requested: false,
  stalls: 0,
  idle_slices: 0,
  queued_at: now.toISOString(),
  status: 'running',
  detail: null,
  synced_count: 0,
  progress: 0,
  total: 0,
  current_item: null,
  attempts: 2,
  heartbeat_at: now.toISOString(),
  not_before: null,
  rerun_requested: false,
  reprocess_only: false,
  created_at: now.toISOString(),
  started_at: now.toISOString(),
  finished_at: null,
} satisfies KbSyncJob

describe('site worker scheduler', () => {
  let worker: ReturnType<typeof startKbSiteLane> | undefined

  beforeEach(() => {
    vi.resetAllMocks()
    vi.useFakeTimers()
    vi.setSystemTime(now)
    h.claimNextKbSyncJob.mockResolvedValue(null)
    h.nextDueKbSyncJobAt.mockResolvedValue(null)
    h.reclaimStuckKbSyncJobs.mockResolvedValue(0)
    h.requeueKbSyncJob.mockResolvedValue(true)
  })

  afterEach(async () => {
    try {
      await worker?.stop()
      worker = undefined
    } finally {
      vi.useRealTimers()
    }
  })

  it('claims a scheduled site job when it becomes due without a notification', async () => {
    const due = new Date(Date.now() + 500)
    h.nextDueKbSyncJobAt.mockResolvedValueOnce(due)
    h.claimNextKbSyncJob.mockImplementation(async () => Date.now() >= due.getTime() ? job : null)
    const run = vi.fn(async () => {
      h.claimNextKbSyncJob.mockResolvedValue(null)
    })
    worker = startKbSiteLane({ run, workers: 1 })

    await vi.advanceTimersByTimeAsync(499)
    expect(run).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(run).toHaveBeenCalledTimes(1)
    expect(run).toHaveBeenCalledWith(job, expect.any(AbortSignal))
    expect(h.claimNextKbSyncJob.mock.calls.every(([lane]) => lane === 'site')).toBe(true)
  })

  it('fills an idle slot on a notification while another job is running', async () => {
    const other = { ...job, id: 43, org_id: 8, site_id: 4, site_host: 'other.example.org' }
    h.claimNextKbSyncJob.mockResolvedValueOnce(job)
    const run = vi.fn(async (_job: KbSyncJob, signal: AbortSignal) => {
      await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }))
    })
    worker = startKbSiteLane({ run, workers: 2 })
    await vi.advanceTimersByTimeAsync(0)
    expect(run).toHaveBeenCalledTimes(1)

    h.claimNextKbSyncJob.mockResolvedValueOnce(other)
    worker.trigger()
    await vi.advanceTimersByTimeAsync(0)
    expect(run).toHaveBeenCalledTimes(2)
    expect(run).toHaveBeenLastCalledWith(other, expect.any(AbortSignal))
  })

  it('aborts and releases an owned site claim on shutdown', async () => {
    h.claimNextKbSyncJob.mockResolvedValueOnce(job)
    let processingSignal: AbortSignal | undefined
    const run = vi.fn(async (_job: KbSyncJob, signal: AbortSignal) => {
      processingSignal = signal
      await new Promise<void>((resolve) => {
        signal.addEventListener('abort', () => resolve(), { once: true })
      })
    })
    worker = startKbSiteLane({ run, workers: 1 })
    await vi.advanceTimersByTimeAsync(0)
    expect(run).toHaveBeenCalledTimes(1)

    await worker.stop()
    expect(processingSignal?.aborted).toBe(true)
    expect(h.requeueKbSyncJob).toHaveBeenCalledWith(job.id, job.attempts, { madeProgress: false, waiting: true })
    const claims = h.claimNextKbSyncJob.mock.calls.length
    worker.trigger()
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(h.claimNextKbSyncJob).toHaveBeenCalledTimes(claims)
  })
})
