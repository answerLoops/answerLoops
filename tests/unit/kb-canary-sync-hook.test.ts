import { describe, it, expect, vi, beforeEach } from 'vitest'

// The internal sync run route re-checks a workspace's canary questions after a
// sync that changed the knowledge base, and adds the outcome to the job's
// one-line summary. Nothing about the canary run may change how the sync
// itself is recorded.

const h = vi.hoisted(() => ({
  getKbSyncJob: vi.fn(),
  finishKbSyncJob: vi.fn(),
  heartbeatKbSyncJob: vi.fn(),
  updateKbSyncJobProgress: vi.fn(),
  assertKbSyncJobOwned: vi.fn(),
  getRepoById: vi.fn(),
  syncNotionToKB: vi.fn(),
  syncRepoToKB: vi.fn(),
  syncDiscussionsToKB: vi.fn(),
  runCanaries: vi.fn(),
}))

vi.mock('@/lib/db/queries/kb-sync-jobs', () => ({
  getKbSyncJob: h.getKbSyncJob,
  finishKbSyncJob: h.finishKbSyncJob,
  heartbeatKbSyncJob: h.heartbeatKbSyncJob,
  updateKbSyncJobProgress: h.updateKbSyncJobProgress,
  assertKbSyncJobOwned: h.assertKbSyncJobOwned,
}))
vi.mock('@/lib/db/queries/github', () => ({ getRepoById: h.getRepoById }))
vi.mock('@/lib/notion/kb-sync', () => ({ syncNotionToKB: h.syncNotionToKB }))
// describeRepoSync and repoSyncChanged stay real: whether a repo sync counts
// as a change is part of what is under test.
vi.mock('@/lib/github/kb-sync', async () => {
  const summary = await vi.importActual<typeof import('@/lib/github/sync-summary')>('@/lib/github/sync-summary')
  return {
    syncRepoToKB: h.syncRepoToKB,
    syncDiscussionsToKB: h.syncDiscussionsToKB,
    describeRepoSync: summary.describeRepoSync,
    repoSyncChanged: summary.repoSyncChanged,
  }
})
vi.mock('@/lib/kb/canary-runner', () => ({ runCanaries: h.runCanaries }))
vi.mock('@/lib/http/bearer-auth', () => ({ isPlatformBotRequest: () => true }))
vi.mock('@/lib/kb-sync/progress', () => ({ throttleProgress: (sink: unknown) => sink }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))

import { canarySummaryLine } from '@/lib/kb/canary'

const run = async () => {
  const { POST } = await import('@/app/api/kb/sync-jobs/run/route')
  return POST(
    new Request('https://app.test/api/kb/sync-jobs/run', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jobId: 5 }),
    })
  )
}
const tick = () => new Promise((r) => setTimeout(r, 0))

const notionJob = { id: 5, status: 'running', attempts: 2, kind: 'notion', org_id: 7, repo_id: null }
const repoJob = (reprocess_only = false) => ({ id: 5, status: 'running', attempts: 2, kind: 'github_repo', org_id: 7, repo_id: 9, reprocess_only })
const repo = { id: 9, owner: 'acme', repo: 'docs', installation_id: 11, kb_paths: null }

const notionResult = (changed: boolean) => ({ synced: 4, truncated: false, pagesCapped: false, databasesCapped: false, changed })
// An incremental repo sync: `updated` set means added/removed/updated are counted.
const incremental = (counts: { added?: number; updated?: number; removed?: number }) => ({
  chunks: 6,
  result: { synced: 6, skipped: 0, updated: counts.updated ?? 0, added: counts.added ?? 0, removed: counts.removed ?? 0, unchanged: 3, missingFolders: [] },
})

const completed = { runId: 1, status: 'completed' as const, total: 3, passed: 2, failed: 1, errored: 0, reason: null }

const storedDetail = () => (h.finishKbSyncJob.mock.calls[0][2] as { detail: string }).detail

beforeEach(() => {
  vi.clearAllMocks()
  h.getKbSyncJob.mockResolvedValue(notionJob)
  h.finishKbSyncJob.mockResolvedValue(true)
  h.heartbeatKbSyncJob.mockResolvedValue(true)
  h.updateKbSyncJobProgress.mockResolvedValue(true)
  h.getRepoById.mockResolvedValue(repo)
  h.syncNotionToKB.mockResolvedValue(notionResult(true))
  h.syncRepoToKB.mockResolvedValue(incremental({ updated: 1 }))
  h.syncDiscussionsToKB.mockResolvedValue(0)
  h.runCanaries.mockResolvedValue(completed)
})

describe('Notion syncs', () => {
  it('re-checks the canaries for the workspace after a sync that changed the knowledge base', async () => {
    const res = await run()
    expect(await res.json()).toMatchObject({ ok: true, ran: true, syncedCount: 4 })
    expect(h.runCanaries).toHaveBeenCalledTimes(1)
    expect(h.runCanaries).toHaveBeenCalledWith(7, { trigger: 'sync', syncJobId: 5 })
  })

  it('runs the canaries only after the sync itself has finished its work', async () => {
    await run()
    expect(h.runCanaries.mock.invocationCallOrder[0]).toBeGreaterThan(h.syncNotionToKB.mock.invocationCallOrder[0])
    expect(h.runCanaries.mock.invocationCallOrder[0]).toBeLessThan(h.finishKbSyncJob.mock.invocationCallOrder[0])
  })

  it('leaves the canaries alone when nothing changed', async () => {
    h.syncNotionToKB.mockResolvedValue(notionResult(false))
    await run()
    expect(h.runCanaries).not.toHaveBeenCalled()
    expect(storedDetail()).toBe('Synced 4 chunks from Notion')
  })

  it('adds the canary summary to the sync detail as "<detail>. <line>"', async () => {
    await run()
    expect(storedDetail()).toBe(`Synced 4 chunks from Notion. ${canarySummaryLine(completed)}`)
    expect(storedDetail()).toBe('Synced 4 chunks from Notion. 1 of 3 canary questions fails. See Knowledge Base → Canary questions')
    expect(h.finishKbSyncJob).toHaveBeenCalledWith(5, 2, expect.objectContaining({ status: 'succeeded', syncedCount: 4 }), expect.any(Number))
  })

  it('leaves the detail unchanged when the runner has nothing to say', async () => {
    h.runCanaries.mockResolvedValue(null) // no canaries, or a run already going
    await run()
    expect(h.runCanaries).toHaveBeenCalled()
    expect(storedDetail()).toBe('Synced 4 chunks from Notion')
  })

  it('still records the sync as succeeded when the canary run itself failed', async () => {
    h.runCanaries.mockResolvedValue({ ...completed, status: 'failed', reason: 'Something went wrong while checking.' })
    const res = await run()
    expect(await res.json()).toMatchObject({ ok: true, ran: true, syncedCount: 4 })
    expect(h.finishKbSyncJob).toHaveBeenCalledWith(5, 2, expect.objectContaining({ status: 'succeeded' }), expect.any(Number))
    expect(storedDetail()).toBe('Synced 4 chunks from Notion. Canary questions could not be checked this time.')
  })

  it('names the skip reason when the canaries were skipped', async () => {
    h.runCanaries.mockResolvedValue({ ...completed, status: 'skipped', reason: 'no AI provider is available for this workspace right now.' })
    await run()
    expect(storedDetail()).toBe(
      'Synced 4 chunks from Notion. Canary questions were not checked: no AI provider is available for this workspace right now.'
    )
  })

  it('does not record the job as ours when the lease was lost while the canaries ran', async () => {
    // Another worker reclaims the job while the canaries are being checked:
    // the last progress write finds no row, but only after the sync returned.
    h.syncNotionToKB.mockImplementation(async (_org: number, opts: { onProgress: (d: number, t: number) => void }) => {
      opts.onProgress(4, 4)
      return notionResult(true)
    })
    h.updateKbSyncJobProgress.mockImplementation(async () => {
      await tick()
      await tick()
      return false
    })
    h.runCanaries.mockImplementation(async () => {
      await tick()
      await tick()
      await tick()
      return completed
    })
    const res = await run()
    expect(await res.json()).toMatchObject({ ok: true, ran: true, superseded: true })
    expect(h.runCanaries).toHaveBeenCalled()
    expect(h.finishKbSyncJob).not.toHaveBeenCalled()
  })

  it('skips the canary run entirely when the lease was already lost before it', async () => {
    h.updateKbSyncJobProgress.mockResolvedValue(false)
    h.syncNotionToKB.mockImplementation(async (_org: number, opts: { onProgress: (d: number, t: number) => void }) => {
      opts.onProgress(4, 4)
      await tick()
      return notionResult(true)
    })
    const res = await run()
    expect(await res.json()).toMatchObject({ superseded: true })
    expect(h.runCanaries).not.toHaveBeenCalled()
    expect(h.finishKbSyncJob).not.toHaveBeenCalled()
  })

  it('does not run the canaries when the sync fails', async () => {
    h.syncNotionToKB.mockRejectedValue(new Error('Notion API down'))
    const res = await run()
    expect(await res.json()).toMatchObject({ failed: true })
    expect(h.runCanaries).not.toHaveBeenCalled()
  })
})

describe('GitHub repository syncs', () => {
  beforeEach(() => {
    h.getKbSyncJob.mockResolvedValue(repoJob())
  })

  for (const [label, counts] of [
    ['a file was updated', { updated: 1 }],
    ['a file was added', { added: 2 }],
    ['a file was removed', { removed: 1 }],
  ] as const) {
    it(`re-checks the canaries when ${label}`, async () => {
      h.syncRepoToKB.mockResolvedValue(incremental(counts))
      await run()
      expect(h.runCanaries).toHaveBeenCalledWith(7, { trigger: 'sync', syncJobId: 5 })
    })
  }

  it('leaves the canaries alone when no file changed and no discussion was imported', async () => {
    h.syncRepoToKB.mockResolvedValue(incremental({}))
    h.syncDiscussionsToKB.mockResolvedValue(0)
    await run()
    expect(h.runCanaries).not.toHaveBeenCalled()
    expect(h.finishKbSyncJob).toHaveBeenCalledWith(5, 2, expect.objectContaining({ status: 'succeeded' }), expect.any(Number))
  })

  it('re-checks the canaries when only discussions were imported', async () => {
    h.syncRepoToKB.mockResolvedValue(incremental({}))
    h.syncDiscussionsToKB.mockResolvedValue(3)
    await run()
    expect(h.runCanaries).toHaveBeenCalledTimes(1)
  })

  it('treats a full rebuild as changed when it synced anything', async () => {
    h.syncRepoToKB.mockResolvedValue({ chunks: 2, result: { synced: 2, skipped: 0, missingFolders: [] } })
    await run()
    expect(h.runCanaries).toHaveBeenCalledTimes(1)
  })

  it('treats a full rebuild that synced nothing as unchanged', async () => {
    h.syncRepoToKB.mockResolvedValue({ chunks: 0, result: { synced: 0, skipped: 0, missingFolders: [] } })
    await run()
    expect(h.runCanaries).not.toHaveBeenCalled()
  })

  it('appends the canary summary to the repository sync detail', async () => {
    await run()
    const detail = storedDetail()
    expect(detail.endsWith(`. ${canarySummaryLine(completed)}`)).toBe(true)
    expect(detail.split(`. ${canarySummaryLine(completed)}`)[0].length).toBeGreaterThan(0)
  })

  describe('background re-processing', () => {
    beforeEach(() => {
      h.getKbSyncJob.mockResolvedValue(repoJob(true))
    })

    it('re-checks the canaries when re-processing changed a file', async () => {
      h.syncRepoToKB.mockResolvedValue(incremental({ updated: 2 }))
      await run()
      expect(h.syncDiscussionsToKB).not.toHaveBeenCalled()
      expect(h.runCanaries).toHaveBeenCalledWith(7, { trigger: 'sync', syncJobId: 5 })
    })

    it('leaves the canaries alone when re-processing changed nothing', async () => {
      h.syncRepoToKB.mockResolvedValue(incremental({}))
      await run()
      expect(h.runCanaries).not.toHaveBeenCalled()
    })
  })
})
