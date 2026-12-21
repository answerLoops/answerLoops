import { describe, it, expect, vi, beforeEach } from 'vitest'

const h = vi.hoisted(() => ({
  getKbSyncJob: vi.fn(),
  finishKbSyncJob: vi.fn(),
  syncNotionToKB: vi.fn(),
  runCanaries: vi.fn(),
}))

vi.mock('@/lib/http/bearer-auth', () => ({ isPlatformBotRequest: () => true }))
vi.mock('@/lib/db/queries/kb-sync-jobs', () => ({
  assertKbSyncJobOwned: vi.fn(),
  getKbSyncJob: h.getKbSyncJob,
  finishKbSyncJob: h.finishKbSyncJob,
  heartbeatKbSyncJob: vi.fn(async () => true),
  updateKbSyncJobProgress: vi.fn(async () => true),
}))
vi.mock('@/lib/db/queries/github', () => ({ getRepoById: vi.fn() }))
vi.mock('@/lib/notion/kb-sync', () => ({ syncNotionToKB: h.syncNotionToKB }))
vi.mock('@/lib/github/kb-sync', () => ({
  syncRepoToKB: vi.fn(),
  syncDiscussionsToKB: vi.fn(),
  describeRepoSync: vi.fn(),
  repoSyncChanged: vi.fn(),
}))
vi.mock('@/lib/kb/canary-runner', () => ({ runCanaries: h.runCanaries }))
vi.mock('@/lib/kb/canary', () => ({ canarySummaryLine: () => '' }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

const req = () =>
  new Request('https://app.test/api/kb/sync-jobs/run', { method: 'POST', body: JSON.stringify({ jobId: 5 }) })

const result = (over: Record<string, unknown>) => ({
  synced: 0,
  changed: false,
  truncated: false,
  pagesCapped: false,
  databasesCapped: false,
  ...over,
})

async function run(notion: Record<string, unknown>): Promise<{ detail: string; syncedCount: number }> {
  h.syncNotionToKB.mockResolvedValue(result(notion))
  const { POST } = await import('@/app/api/kb/sync-jobs/run/route')
  await POST(req())
  const [, , outcome] = h.finishKbSyncJob.mock.calls[0]
  expect(outcome.status).toBe('succeeded')
  return outcome
}

beforeEach(() => {
  vi.clearAllMocks()
  h.getKbSyncJob.mockResolvedValue({ id: 5, org_id: 3, kind: 'notion', status: 'running', attempts: 1 })
  h.finishKbSyncJob.mockResolvedValue(true)
  h.runCanaries.mockResolvedValue([])
})

describe('POST /api/kb/sync-jobs/run, Notion result message', () => {
  it('says the live articles were kept, not that chunks synced, when a cap stopped a sync that replaced nothing', async () => {
    for (const cap of [{ pagesCapped: true }, { databasesCapped: true }]) {
      h.finishKbSyncJob.mockClear()
      const out = await run({ ...cap, changed: false, synced: 120 })
      expect(out.detail).toContain('existing articles were kept and nothing was replaced')
      expect(out.detail).not.toMatch(/Synced \d+ chunks/)
    }
    expect(h.runCanaries).not.toHaveBeenCalled()
  })

  it('still reports the synced count and the cap note when a capped sync did replace content', async () => {
    const out = await run({ pagesCapped: true, changed: true, synced: 40 })
    expect(out.detail).toBe('Synced 40 chunks from Notion — the page limit was hit, some content was skipped')
    expect(out.syncedCount).toBe(40)
    expect(h.runCanaries).toHaveBeenCalledTimes(1)
  })

  it('reports a plain sync with no note', async () => {
    const out = await run({ changed: true, synced: 7 })
    expect(out.detail).toBe('Synced 7 chunks from Notion')
  })
})
