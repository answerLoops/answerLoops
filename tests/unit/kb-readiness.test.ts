import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ requireOrgAccess: vi.fn(), getKnowledgeReadiness: vi.fn() }))
vi.mock('@/lib/auth/org', () => ({ requireOrgAccess: h.requireOrgAccess }))
vi.mock('@/lib/db/queries/kb-readiness', () => ({ getKnowledgeReadiness: h.getKnowledgeReadiness }))
vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn() } }))

import { GET } from '@/app/api/kb/readiness/route'
import { decideReadiness, parseReadiness, type SourceRun } from '@/lib/kb/readiness'

const run = (status: SourceRun['status'], over: Partial<SourceRun> = {}): SourceRun => ({
  status, detail: null, progress: 0, total: 0, source: 'acme/docs', ...over,
})

describe('decideReadiness', () => {
  it.each(['queued', 'running', 'succeeded', 'failed', 'cancelled'] as const)('is ready with a usable article whatever a %s run says', (status) => {
    expect(decideReadiness({ answerable: true, hasArticles: true, runs: [run(status)] })).toEqual({ state: 'ready' })
  })

  it('shows a running import before a queued one, and either before an older failure', () => {
    const runs = [run('failed', { source: 'Notion' }), run('queued'), run('running', { source: 'docs.example.com', progress: 2, total: 9 })]
    expect(decideReadiness({ answerable: false, hasArticles: false, runs })).toEqual({
      state: 'importing', source: 'docs.example.com', progress: 2, total: 9,
    })
    expect(decideReadiness({ answerable: false, hasArticles: false, runs: runs.slice(0, 2) })).toMatchObject({ state: 'importing', source: 'acme/docs' })
  })

  it('reports a failure even when another source finished with nothing usable', () => {
    const runs = [run('succeeded'), run('failed', { source: 'Notion', detail: 'Reconnect Notion.' })]
    expect(decideReadiness({ answerable: false, hasArticles: true, runs })).toEqual({ state: 'failed', source: 'Notion', detail: 'Reconnect Notion.' })
  })

  it('tells content no answer can use from an empty workspace', () => {
    expect(decideReadiness({ answerable: false, hasArticles: true, runs: [] })).toEqual({ state: 'not_usable' })
    expect(decideReadiness({ answerable: false, hasArticles: false, runs: [run('succeeded')] })).toEqual({ state: 'not_usable' })
    expect(decideReadiness({ answerable: false, hasArticles: false, runs: [] })).toEqual({ state: 'empty' })
    expect(decideReadiness({ answerable: false, hasArticles: false, runs: [run('cancelled')] })).toEqual({ state: 'empty' })
  })
})

describe('parseReadiness', () => {
  it.each([null, undefined, 'ready', {}, { error: 'Unauthorized' }, { state: 'done' }, { state: 1 }])('reads %j as no answer', (body) => {
    expect(parseReadiness(body)).toBeNull()
  })

  it('keeps a known state', () => {
    expect(parseReadiness({ state: 'ready' })).toEqual({ state: 'ready' })
  })
})

describe('GET /api/kb/readiness', () => {
  const request = new Request('http://localhost/api/kb/readiness')

  beforeEach(() => {
    h.requireOrgAccess.mockReset().mockResolvedValue({ ok: true, orgId: 7 })
    h.getKnowledgeReadiness.mockReset().mockResolvedValue({ state: 'ready' })
  })

  it('reads the signed-in workspace only', async () => {
    const res = await GET(request)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ state: 'ready' })
    expect(h.getKnowledgeReadiness).toHaveBeenCalledExactlyOnceWith(7)
  })

  it('refuses a signed-out request without reading anything', async () => {
    h.requireOrgAccess.mockResolvedValue({ ok: false, error: 'Unauthorized' })
    expect((await GET(request)).status).toBe(401)
    expect(h.getKnowledgeReadiness).not.toHaveBeenCalled()
  })

  it('answers 500 without the cause when the lookup fails', async () => {
    h.getKnowledgeReadiness.mockRejectedValue(new Error('connection to db-1 refused'))
    const res = await GET(request)
    expect(res.status).toBe(500)
    expect(await res.json()).toEqual({ error: 'Internal server error' })
  })
})
