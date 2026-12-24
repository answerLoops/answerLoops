import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

// Agent access to canary questions (#712): getCanariesCore (lib/agent/core.ts)
// behind the MCP tool get_canaries and the REST route
// GET /api/v1/agent/kb/canaries, which needs the kb:read scope. The storage
// layer and the key lookup are replaced; the auth gate, the core and the
// tool registry are real.

const VALID_KEY = `al_live_${'a'.repeat(64)}`

const h = vi.hoisted(() => ({
  listCanariesWithResults: vi.fn(),
  getCanaryArticleTitles: vi.fn(),
  resolveApiKey: vi.fn(),
  rateLimitShared: vi.fn(),
}))

vi.mock('@/lib/db/queries/kb-canaries', () => ({
  listCanariesWithResults: h.listCanariesWithResults,
  getCanaryArticleTitles: h.getCanaryArticleTitles,
}))
vi.mock('@/lib/db/queries/api-keys', () => ({ resolveApiKey: h.resolveApiKey }))
vi.mock('@/lib/ratelimit', () => ({ rateLimitShared: h.rateLimitShared }))
vi.mock('@/lib/billing/entitlements-server', () => ({ orgRateLimitPerMinute: vi.fn(async () => 60), orgHasFeature: vi.fn(async () => false) }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))

import { getCanariesCore } from '@/lib/agent/core'
import { TOOL_SCOPES } from '@/lib/agent/scopes'
import { MCP_TOOLS, callMcpTool } from '@/lib/mcp/tools'

const base = {
  mustInclude: ['14 days'],
  mustNotInclude: ['30 days'],
  note: null,
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-01T00:00:00Z',
  driftState: 'passing' as const,
}
const result = (over: Record<string, unknown>) => ({
  runId: 4,
  outcome: 'pass',
  missing: [],
  stale: [],
  articleIds: [10],
  checkedAt: '2026-12-02T00:00:00Z',
  editedSince: false,
  ...over,
})

const fixture = {
  latestRun: {
    id: 4,
    trigger: 'sync',
    status: 'completed',
    skipReason: null,
    total: 6,
    passed: 1,
    failed: 2,
    errored: 1,
    startedAt: '2026-12-02T00:00:00Z',
    finishedAt: '2026-12-02T00:00:05Z',
  },
  canaries: [
    { ...base, id: 1, question: 'Passing?', note: 'from sales', lastResult: result({}) },
    {
      ...base,
      id: 2,
      question: 'Failing?',
      lastResult: result({ outcome: 'fail', missing: ['14 days'], stale: [{ phrase: '30 days', articleId: 11 }, { phrase: 'old', articleId: 12 }], articleIds: [11, 12] }),
    },
    { ...base, id: 3, question: 'Errored?', lastResult: result({ outcome: 'error', articleIds: [] }) },
    { ...base, id: 4, question: 'Never checked?', lastResult: null },
    { ...base, id: 5, question: 'Edited after a fail?', lastResult: result({ outcome: 'fail', editedSince: true }) },
    { ...base, id: 6, question: 'Edited after a pass?', lastResult: result({ outcome: 'pass', editedSince: true }) },
  ],
}

beforeEach(() => {
  vi.clearAllMocks()
  h.listCanariesWithResults.mockResolvedValue(fixture)
  h.getCanaryArticleTitles.mockResolvedValue({ 11: 'Old refund policy' })
  h.resolveApiKey.mockResolvedValue({ orgId: 7, keyId: 9, scopes: ['kb:read'] })
  h.rateLimitShared.mockResolvedValue({ ok: true, retryAfterMs: 0, count: 1, resetAt: new Date(Date.now() + 60_000) })
})

describe('getCanariesCore', () => {
  it('gives each canary a status from its latest result', async () => {
    const res = await getCanariesCore(7)
    if (!res.ok) throw new Error(res.error)
    expect(res.data.canaries.map((c) => [c.id, c.status])).toEqual([
      [1, 'passing'],
      [2, 'failing'],
      [3, 'could_not_check'],
      [4, 'not_checked'],
      [5, 'edited'],
      [6, 'edited'],
    ])
  })

  it('counts each status in the summary', async () => {
    const res = await getCanariesCore(7)
    if (!res.ok) throw new Error(res.error)
    expect(res.data.summary).toEqual({ total: 6, passing: 1, failing: 1, could_not_check: 1, not_checked: 1, edited: 2 })
  })

  it('reads only the caller workspace and names stale articles within it, or null once deleted', async () => {
    const res = await getCanariesCore(7)
    if (!res.ok) throw new Error(res.error)
    expect(h.listCanariesWithResults).toHaveBeenCalledWith(7)
    expect(h.getCanaryArticleTitles).toHaveBeenCalledExactlyOnceWith(7, [11, 12])
    expect(res.data.canaries[1]).toEqual({
      id: 2,
      question: 'Failing?',
      must_include: ['14 days'],
      must_not_include: ['30 days'],
      note: null,
      status: 'failing',
      last_result: {
        outcome: 'fail',
        checked_at: '2026-12-02T00:00:00Z',
        missing: ['14 days'],
        stale: [
          { phrase: '30 days', article_id: 11, article_title: 'Old refund policy' },
          { phrase: 'old', article_id: 12, article_title: null },
        ],
        article_ids: [11, 12],
      },
    })
  })

  it('uses snake_case and leaves out internal fields like the drift state and run id', async () => {
    const res = await getCanariesCore(7)
    if (!res.ok) throw new Error(res.error)
    const first = res.data.canaries[0]
    expect(Object.keys(first).sort()).toEqual(['id', 'last_result', 'must_include', 'must_not_include', 'note', 'question', 'status'])
    expect(first.note).toBe('from sales')
    expect(Object.keys(first.last_result!).sort()).toEqual(['article_ids', 'checked_at', 'missing', 'outcome', 'stale'])
    expect(res.data.canaries[3].last_result).toBeNull()
  })

  it('reports the latest run', async () => {
    const res = await getCanariesCore(7)
    if (!res.ok) throw new Error(res.error)
    expect(res.data.latest_run).toEqual({
      trigger: 'sync',
      status: 'completed',
      skip_reason: null,
      total: 6,
      passed: 1,
      failed: 2,
      errored: 1,
      started_at: '2026-12-02T00:00:00Z',
      finished_at: '2026-12-02T00:00:05Z',
    })
  })

  it('returns an empty report for a workspace with no canaries', async () => {
    h.listCanariesWithResults.mockResolvedValue({ canaries: [], latestRun: null })
    h.getCanaryArticleTitles.mockResolvedValue({})
    const res = await getCanariesCore(7)
    expect(res).toEqual({
      ok: true,
      data: { summary: { total: 0, passing: 0, failing: 0, could_not_check: 0, not_checked: 0, edited: 0 }, latest_run: null, canaries: [] },
    })
  })
})

describe('MCP get_canaries', () => {
  it('is registered with kb:read and takes no arguments', () => {
    const def = MCP_TOOLS.find((t) => t.name === 'get_canaries')
    expect(def).toBeDefined()
    expect(TOOL_SCOPES.get_canaries).toBe('kb:read')
    expect(def!._meta).toEqual({ requiredScope: 'kb:read' })
    expect(def!.inputSchema).toEqual({ type: 'object', properties: {} })
  })

  it('returns the core report as JSON text for the key’s workspace', async () => {
    const out = await callMcpTool('get_canaries', {}, 7, 9)
    expect(out.isError).toBeFalsy()
    const data = JSON.parse(out.content[0].text)
    expect(data.summary).toEqual({ total: 6, passing: 1, failing: 1, could_not_check: 1, not_checked: 1, edited: 2 })
    expect(h.listCanariesWithResults).toHaveBeenCalledWith(7)
  })

  it('returns an error result instead of throwing when loading fails', async () => {
    h.listCanariesWithResults.mockRejectedValue(new Error('db down'))
    const out = await callMcpTool('get_canaries', {}, 7, 9)
    expect(out.isError).toBe(true)
  })
})

describe('GET /api/v1/agent/kb/canaries', () => {
  const get = async (key: string | null = VALID_KEY) => {
    const { GET } = await import('@/app/api/v1/agent/kb/canaries/route')
    return GET(new NextRequest('https://answerloops.com/api/v1/agent/kb/canaries', { headers: key ? { authorization: `Bearer ${key}` } : {} }))
  }

  it('returns the report to a key with kb:read, with rate-limit headers', async () => {
    const res = await get()
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.summary.total).toBe(6)
    expect(body.canaries).toHaveLength(6)
    expect(res.headers.get('RateLimit-Limit')).toBe('60')
    expect(h.listCanariesWithResults).toHaveBeenCalledWith(7)
  })

  it('answers 403 naming kb:read to a key without it, and reads nothing', async () => {
    h.resolveApiKey.mockResolvedValue({ orgId: 7, keyId: 9, scopes: ['faq:read', 'tickets:read'] })
    const res = await get()
    expect(res.status).toBe(403)
    expect(res.headers.get('WWW-Authenticate')).toContain('scope="kb:read"')
    expect(h.listCanariesWithResults).not.toHaveBeenCalled()
  })

  it('answers 401 without a key, and reads nothing', async () => {
    const res = await get(null)
    expect(res.status).toBe(401)
    expect(h.listCanariesWithResults).not.toHaveBeenCalled()
  })

  it('answers 401 for an unknown key', async () => {
    h.resolveApiKey.mockResolvedValue(null)
    expect((await get()).status).toBe(401)
    expect(h.listCanariesWithResults).not.toHaveBeenCalled()
  })
})
