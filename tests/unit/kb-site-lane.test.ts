import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { startKbSiteLane } from '../../bot/kb-site-lane'
import type { KbSyncJob } from '@/lib/db/queries/kb-sync-jobs'

const h = vi.hoisted(() => ({
  claimNextKbSyncJob: vi.fn(),
  heartbeatKbSyncJob: vi.fn(),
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
    h.heartbeatKbSyncJob.mockResolvedValue(true)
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

  it('heartbeats a running slice and reclaims only jobs idle longer than the slice limit allows', async () => {
    h.claimNextKbSyncJob.mockResolvedValueOnce(job)
    let finish!: () => void
    const run = vi.fn(() => new Promise<void>((resolve) => { finish = resolve }))
    worker = startKbSiteLane({ run, workers: 1 })
    await vi.advanceTimersByTimeAsync(0)

    await vi.advanceTimersByTimeAsync(30_000)
    expect(h.heartbeatKbSyncJob).toHaveBeenCalledWith(job.id, job.attempts)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(h.heartbeatKbSyncJob).toHaveBeenCalledTimes(3)
    // The threshold stays above the heartbeat interval and is not the run timeout.
    expect(h.reclaimStuckKbSyncJobs).toHaveBeenCalledWith(5 * 60_000, 3, 'site')

    finish()
    await vi.advanceTimersByTimeAsync(0)
    const beats = h.heartbeatKbSyncJob.mock.calls.length
    await vi.advanceTimersByTimeAsync(120_000)
    expect(h.heartbeatKbSyncJob).toHaveBeenCalledTimes(beats)
  })

  it('aborts a slice whose lease was lost', async () => {
    h.claimNextKbSyncJob.mockResolvedValueOnce(job)
    h.heartbeatKbSyncJob.mockResolvedValue(false)
    let sliceSignal: AbortSignal | undefined
    const run = vi.fn(async (_job: KbSyncJob, signal: AbortSignal) => {
      sliceSignal = signal
      await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }))
    })
    worker = startKbSiteLane({ run, workers: 1 })
    await vi.advanceTimersByTimeAsync(30_000)

    expect(sliceSignal?.aborted).toBe(true)
    // Another worker holds the job now, so this one hands nothing back.
    expect(h.requeueKbSyncJob).not.toHaveBeenCalled()
  })

  it('hands a job back as an idle slice when its processor throws', async () => {
    h.claimNextKbSyncJob.mockResolvedValueOnce(job)
    const run = vi.fn(async () => { throw new Error('processor failed') })
    worker = startKbSiteLane({ run, workers: 1 })
    await vi.advanceTimersByTimeAsync(0)

    expect(h.requeueKbSyncJob).toHaveBeenCalledTimes(1)
    expect(h.requeueKbSyncJob).toHaveBeenCalledWith(job.id, job.attempts, { madeProgress: false, notBefore: new Date(now.getTime() + 30_000) })
  })

  it('waits longer after each idle slice in a row, up to five minutes', async () => {
    const waits: number[] = []
    for (const idle of [0, 1, 2, 3, 4, 9]) {
      h.requeueKbSyncJob.mockClear()
      h.claimNextKbSyncJob.mockResolvedValueOnce({ ...job, idle_slices: idle })
      const w = startKbSiteLane({ run: vi.fn(async () => { throw new Error('app unreachable') }), workers: 1 })
      await vi.advanceTimersByTimeAsync(0)
      const opts = h.requeueKbSyncJob.mock.calls[0][2] as { notBefore: Date }
      waits.push(opts.notBefore.getTime() - Date.now())
      await w.stop()
    }
    expect(waits).toEqual([30_000, 60_000, 120_000, 240_000, 300_000, 300_000])
  })

  it('hands a job back as an idle slice when a slice runs out of time', async () => {
    h.claimNextKbSyncJob.mockResolvedValueOnce(job)
    const run = vi.fn((_job: KbSyncJob, signal: AbortSignal) =>
      new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true })))
    worker = startKbSiteLane({ run, workers: 1 })
    await vi.advanceTimersByTimeAsync(6 * 60_000)

    expect(h.requeueKbSyncJob).toHaveBeenCalledWith(job.id, job.attempts, { madeProgress: false, notBefore: expect.any(Date) })
  })

  it('leaves a job alone when its processor finishes normally', async () => {
    h.claimNextKbSyncJob.mockResolvedValueOnce(job)
    worker = startKbSiteLane({ run: vi.fn(async () => {}), workers: 1 })
    await vi.advanceTimersByTimeAsync(0)

    expect(h.requeueKbSyncJob).not.toHaveBeenCalled()
  })

  it('waits for an aborted slice to stop before handing its claim back', async () => {
    h.claimNextKbSyncJob.mockResolvedValueOnce(job)
    let stopSlice!: () => void
    const run = vi.fn((_job: KbSyncJob, _signal: AbortSignal) => new Promise<void>((resolve) => { stopSlice = resolve }))
    worker = startKbSiteLane({ run, workers: 1 })
    await vi.advanceTimersByTimeAsync(0)

    let stopped = false
    const stopping = worker.stop().then(() => { stopped = true })
    await vi.advanceTimersByTimeAsync(5_000)
    expect(h.requeueKbSyncJob).not.toHaveBeenCalled()
    expect(stopped).toBe(false)

    stopSlice()
    await stopping
    expect(h.requeueKbSyncJob).toHaveBeenCalledWith(job.id, job.attempts, { madeProgress: false, waiting: true })
  })

  it('hands a claim back after the grace period when a slice will not stop', async () => {
    h.claimNextKbSyncJob.mockResolvedValueOnce(job)
    worker = startKbSiteLane({ run: vi.fn(() => new Promise<void>(() => {})), workers: 1 })
    await vi.advanceTimersByTimeAsync(0)

    const stopping = worker.stop()
    await vi.advanceTimersByTimeAsync(9_999)
    expect(h.requeueKbSyncJob).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    await stopping
    expect(h.requeueKbSyncJob).toHaveBeenCalledWith(job.id, job.attempts, { madeProgress: false, waiting: true })
  })

  it.each(['', '  '])('uses the default worker count when KB_SITE_IMPORT_WORKERS is %j', async (value) => {
    vi.stubEnv('KB_SITE_IMPORT_WORKERS', value)
    try {
      const others = [{ ...job, id: 43 }, { ...job, id: 44 }]
      h.claimNextKbSyncJob.mockResolvedValueOnce(job).mockResolvedValueOnce(others[0]).mockResolvedValueOnce(others[1])
      const run = vi.fn((_job: KbSyncJob, signal: AbortSignal) =>
        new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true })))
      worker = startKbSiteLane({ run })
      await vi.advanceTimersByTimeAsync(0)

      expect(run).toHaveBeenCalledTimes(2)
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('still rejects a worker count that is not a positive whole number', () => {
    vi.stubEnv('KB_SITE_IMPORT_WORKERS', '0')
    try {
      expect(() => startKbSiteLane({ run: vi.fn() })).toThrow(RangeError)
    } finally {
      vi.unstubAllEnvs()
    }
  })
})
