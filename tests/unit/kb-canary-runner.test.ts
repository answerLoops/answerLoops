import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NoAIProviderConfiguredError, PlatformBudgetExhaustedError } from '@/lib/ai/models'
import { ANSWER_CONTEXT_ARTICLES } from '@/lib/kb/answer-context'

// runCanaries (lib/kb/canary-runner.ts) with its embedding, retrieval and
// storage replaced. It runs after a sync or re-embed has finished its own
// work, so it must never throw, must close every run it opens, and must judge
// exactly what the live answer path would be given.

const h = vi.hoisted(() => ({
  embedText: vi.fn(),
  assertEmbeddingAvailable: vi.fn(),
  getKBContext: vi.fn(),
  listCanaries: vi.fn(),
  startCanaryRun: vi.fn(),
  recordCanaryResult: vi.fn(),
  finishCanaryRun: vi.fn(),
  pruneCanaryRuns: vi.fn(),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

vi.mock('@/lib/ai/embed', () => ({ embedText: h.embedText, assertEmbeddingAvailable: h.assertEmbeddingAvailable }))
vi.mock('@/lib/db/queries/kb', () => ({ getKBContext: h.getKBContext }))
vi.mock('@/lib/db/queries/kb-canaries', () => ({
  listCanaries: h.listCanaries,
  startCanaryRun: h.startCanaryRun,
  recordCanaryResult: h.recordCanaryResult,
  finishCanaryRun: h.finishCanaryRun,
  pruneCanaryRuns: h.pruneCanaryRuns,
}))
vi.mock('@/lib/logger', () => ({ logger: h.logger }))

import { runCanaries } from '@/lib/kb/canary-runner'

const ORG = 7
const RUN = 41

const canary = (id: number, question: string, mustInclude: string[] = [], mustNotInclude: string[] = []) => ({
  id,
  question,
  mustInclude,
  mustNotInclude,
  note: null,
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-01T00:00:00Z',
})

const article = (articleId: number, summary: string, answer: string) => ({ articleId, summary, answer })

// Each question embeds to a vector that names it, so retrieval can answer per question.
const vectorFor = (question: string) => [question.length, 0.5]

beforeEach(() => {
  vi.clearAllMocks()
  h.startCanaryRun.mockResolvedValue(RUN)
  h.assertEmbeddingAvailable.mockResolvedValue(undefined)
  h.embedText.mockImplementation(async (q: string) => vectorFor(q))
  h.getKBContext.mockResolvedValue([])
  h.recordCanaryResult.mockResolvedValue(undefined)
  h.finishCanaryRun.mockResolvedValue(undefined)
  h.pruneCanaryRuns.mockResolvedValue(undefined)
})

describe('runCanaries — nothing to do', () => {
  it('returns null and opens no run when the workspace has no canaries', async () => {
    h.listCanaries.mockResolvedValue([])
    expect(await runCanaries(ORG, { trigger: 'sync', syncJobId: 3 })).toBeNull()
    expect(h.startCanaryRun).not.toHaveBeenCalled()
    expect(h.embedText).not.toHaveBeenCalled()
    expect(h.finishCanaryRun).not.toHaveBeenCalled()
  })

  it('returns null and does no work when another run is already going', async () => {
    h.listCanaries.mockResolvedValue([canary(1, 'How long do refunds take?')])
    h.startCanaryRun.mockResolvedValue(null)
    expect(await runCanaries(ORG, { trigger: 'manual', startedBy: 9 })).toBeNull()
    expect(h.startCanaryRun).toHaveBeenCalledWith({ orgId: ORG, trigger: 'manual', syncJobId: undefined, startedBy: 9 })
    expect(h.assertEmbeddingAvailable).not.toHaveBeenCalled()
    expect(h.embedText).not.toHaveBeenCalled()
    expect(h.finishCanaryRun).not.toHaveBeenCalled()
  })
})

describe('runCanaries — judging', () => {
  it('judges each canary on what retrieval returns and records the details', async () => {
    h.listCanaries.mockResolvedValue([
      canary(1, 'How long do refunds take?', ['14 days'], ['30 days']),
      canary(2, 'Do you support SSO?', ['SAML'], []),
      canary(3, 'Where is the API key?', ['Settings'], ['legacy console']),
    ])
    h.getKBContext.mockImplementation(async (vector: number[]) => {
      if (vector[0] === 'How long do refunds take?'.length) {
        return [article(10, 'Refunds', 'Refunds are paid within 14 days.'), article(11, 'Old refunds', 'We refund within 30 days.')]
      }
      if (vector[0] === 'Do you support SSO?'.length) return [article(20, 'SSO', 'We support SAML on every plan.')]
      return [article(30, 'API keys', 'Open Settings, then API.')]
    })

    const summary = await runCanaries(ORG, { trigger: 'sync', syncJobId: 3 })

    expect(summary).toEqual({ runId: RUN, status: 'completed', total: 3, passed: 2, failed: 1, errored: 0, reason: null })
    expect(h.startCanaryRun).toHaveBeenCalledWith({ orgId: ORG, trigger: 'sync', syncJobId: 3, startedBy: undefined })
    expect(h.recordCanaryResult).toHaveBeenCalledTimes(3)
    expect(h.recordCanaryResult).toHaveBeenCalledWith({
      runId: RUN,
      orgId: ORG,
      canaryId: 1,
      outcome: 'fail',
      missing: [],
      stale: [{ phrase: '30 days', articleId: 11 }],
      articleIds: [10, 11],
    })
    expect(h.recordCanaryResult).toHaveBeenCalledWith({
      runId: RUN,
      orgId: ORG,
      canaryId: 2,
      outcome: 'pass',
      missing: [],
      stale: [],
      articleIds: [20],
    })
    expect(h.recordCanaryResult).toHaveBeenCalledWith(
      expect.objectContaining({ canaryId: 3, outcome: 'pass', articleIds: [30] })
    )
    expect(h.finishCanaryRun).toHaveBeenCalledTimes(1)
    expect(h.finishCanaryRun).toHaveBeenCalledWith(RUN, ORG, { status: 'completed', total: 3, passed: 2, failed: 1, errored: 0 })
  })

  it('records missing must-include phrases', async () => {
    h.listCanaries.mockResolvedValue([canary(1, 'Is there a free plan?', ['free plan', '5 seats'])])
    h.getKBContext.mockResolvedValue([article(10, 'Pricing', 'There is a free plan for small teams.')])
    const summary = await runCanaries(ORG, { trigger: 'manual' })
    expect(summary).toMatchObject({ status: 'completed', passed: 0, failed: 1 })
    expect(h.recordCanaryResult).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'fail', missing: ['5 seats'], articleIds: [10] }))
  })

  it('judges title and body together, as the answer path is given them', async () => {
    h.listCanaries.mockResolvedValue([canary(1, 'Refunds?', ['Refund policy', '14 days'])])
    h.getKBContext.mockResolvedValue([article(10, 'Refund policy', 'Paid within 14 days.')])
    expect(await runCanaries(ORG, { trigger: 'manual' })).toMatchObject({ passed: 1, failed: 0 })
  })

  it('retrieves for the workspace with the same article count the answer path uses', async () => {
    h.listCanaries.mockResolvedValue([canary(1, 'Refunds?'), canary(2, 'SSO?')])
    await runCanaries(ORG, { trigger: 'embedding_change' })
    expect(h.embedText).toHaveBeenCalledWith('Refunds?', ORG)
    expect(h.embedText).toHaveBeenCalledWith('SSO?', ORG)
    expect(h.getKBContext).toHaveBeenCalledTimes(2)
    for (const call of h.getKBContext.mock.calls) {
      expect(call[1]).toBe(ANSWER_CONTEXT_ARTICLES)
      expect(call[2]).toBe(ORG)
    }
    expect(h.getKBContext).toHaveBeenCalledWith(vectorFor('Refunds?'), ANSWER_CONTEXT_ARTICLES, ORG)
  })

  it('prunes old runs once the run is closed', async () => {
    h.listCanaries.mockResolvedValue([canary(1, 'Refunds?')])
    await runCanaries(ORG, { trigger: 'manual' })
    expect(h.pruneCanaryRuns).toHaveBeenCalledWith(ORG)
    const finishOrder = h.finishCanaryRun.mock.invocationCallOrder[0]
    const pruneOrder = h.pruneCanaryRuns.mock.invocationCallOrder[0]
    expect(pruneOrder).toBeGreaterThan(finishOrder)
  })

  it('still reports the run as completed when pruning fails', async () => {
    h.listCanaries.mockResolvedValue([canary(1, 'Refunds?')])
    h.pruneCanaryRuns.mockRejectedValue(new Error('prune failed'))
    expect(await runCanaries(ORG, { trigger: 'manual' })).toMatchObject({ status: 'completed', passed: 1 })
    expect(h.finishCanaryRun).toHaveBeenCalledTimes(1)
  })
})

describe('runCanaries — no AI provider', () => {
  it('skips the run with a reason when embedding is unavailable before it starts', async () => {
    h.listCanaries.mockResolvedValue([canary(1, 'Refunds?'), canary(2, 'SSO?')])
    h.assertEmbeddingAvailable.mockRejectedValue(new NoAIProviderConfiguredError(ORG))
    const summary = await runCanaries(ORG, { trigger: 'sync', syncJobId: 3 })
    expect(summary).toEqual({
      runId: RUN,
      status: 'skipped',
      total: 2,
      passed: 0,
      failed: 0,
      errored: 0,
      reason: 'no AI provider is available for this workspace right now.',
    })
    expect(h.finishCanaryRun).toHaveBeenCalledWith(RUN, ORG, {
      status: 'skipped',
      skipReason: 'no AI provider is available for this workspace right now.',
      total: 2,
      passed: 0,
      failed: 0,
      errored: 0,
    })
    expect(h.embedText).not.toHaveBeenCalled()
    expect(h.recordCanaryResult).not.toHaveBeenCalled()
  })

  it('uses the allowance message when the workspace is out of included usage', async () => {
    h.listCanaries.mockResolvedValue([canary(1, 'Refunds?')])
    const err = new PlatformBudgetExhaustedError(ORG, 'embedding', 'plan')
    h.assertEmbeddingAvailable.mockRejectedValue(err)
    const summary = await runCanaries(ORG, { trigger: 'manual' })
    expect(summary).toMatchObject({ status: 'skipped', reason: err.userMessage })
    expect(h.finishCanaryRun).toHaveBeenCalledWith(RUN, ORG, expect.objectContaining({ status: 'skipped', skipReason: err.userMessage }))
  })

  it('stops with the tally so far when the provider goes away part way through', async () => {
    h.listCanaries.mockResolvedValue([
      canary(1, 'one', ['refund']),
      canary(2, 'two', ['missing phrase']),
      canary(3, 'three'),
      canary(4, 'four'),
    ])
    h.getKBContext.mockResolvedValue([article(10, 'Refunds', 'refund within 14 days')])
    h.embedText.mockImplementation(async (q: string) => {
      if (q === 'three') throw new NoAIProviderConfiguredError(ORG)
      return vectorFor(q)
    })
    const summary = await runCanaries(ORG, { trigger: 'sync' })
    expect(summary).toEqual({
      runId: RUN,
      status: 'skipped',
      total: 4,
      passed: 1,
      failed: 1,
      errored: 0,
      reason: 'no AI provider is available for this workspace right now.',
    })
    expect(h.recordCanaryResult).toHaveBeenCalledTimes(2)
    expect(h.embedText).not.toHaveBeenCalledWith('four', ORG)
    expect(h.finishCanaryRun).toHaveBeenCalledTimes(1)
    expect(h.finishCanaryRun).toHaveBeenCalledWith(RUN, ORG, expect.objectContaining({ status: 'skipped', passed: 1, failed: 1, errored: 0, total: 4 }))
    expect(h.pruneCanaryRuns).not.toHaveBeenCalled()
  })
})

describe('runCanaries — errors', () => {
  it('marks a canary that could not be embedded as an error and judges the rest', async () => {
    h.listCanaries.mockResolvedValue([canary(1, 'one'), canary(2, 'two'), canary(3, 'three', ['absent'])])
    h.embedText.mockImplementation(async (q: string) => {
      if (q === 'two') throw new Error('provider timed out')
      return vectorFor(q)
    })
    const summary = await runCanaries(ORG, { trigger: 'manual' })
    expect(summary).toEqual({ runId: RUN, status: 'completed', total: 3, passed: 1, failed: 1, errored: 1, reason: null })
    expect(h.recordCanaryResult).toHaveBeenCalledWith({ runId: RUN, orgId: ORG, canaryId: 2, outcome: 'error' })
    expect(h.recordCanaryResult).toHaveBeenCalledWith(expect.objectContaining({ canaryId: 1, outcome: 'pass' }))
    expect(h.recordCanaryResult).toHaveBeenCalledWith(expect.objectContaining({ canaryId: 3, outcome: 'fail', missing: ['absent'] }))
    expect(h.getKBContext).toHaveBeenCalledTimes(2)
    expect(h.finishCanaryRun).toHaveBeenCalledWith(RUN, ORG, { status: 'completed', total: 3, passed: 1, failed: 1, errored: 1 })
  })

  it('records the run as failed and returns, without throwing, when retrieval fails', async () => {
    h.listCanaries.mockResolvedValue([canary(1, 'one'), canary(2, 'two')])
    h.getKBContext
      .mockResolvedValueOnce([article(10, 'A', 'b')])
      .mockRejectedValueOnce(new Error('connection reset'))
    const summary = await runCanaries(ORG, { trigger: 'sync', syncJobId: 3 })
    expect(summary).toEqual({
      runId: RUN,
      status: 'failed',
      total: 2,
      passed: 1,
      failed: 0,
      errored: 0,
      reason: 'Something went wrong while checking.',
    })
    expect(h.finishCanaryRun).toHaveBeenCalledTimes(1)
    expect(h.finishCanaryRun).toHaveBeenCalledWith(RUN, ORG, {
      status: 'failed',
      skipReason: 'Something went wrong while checking.',
      total: 2,
      passed: 1,
      failed: 0,
      errored: 0,
    })
    expect(h.pruneCanaryRuns).not.toHaveBeenCalled()
    expect(h.logger.error).toHaveBeenCalled()
  })

  it('does not throw even when closing the failed run also fails', async () => {
    h.listCanaries.mockResolvedValue([canary(1, 'one')])
    h.getKBContext.mockRejectedValue(new Error('connection reset'))
    h.finishCanaryRun.mockRejectedValue(new Error('still down'))
    await expect(runCanaries(ORG, { trigger: 'sync' })).resolves.toMatchObject({ runId: RUN, status: 'failed' })
    expect(h.finishCanaryRun).toHaveBeenCalledTimes(1)
  })

  it('treats a failure to close a completed run as a failed run, without throwing', async () => {
    h.listCanaries.mockResolvedValue([canary(1, 'one')])
    h.finishCanaryRun.mockRejectedValue(new Error('write failed'))
    await expect(runCanaries(ORG, { trigger: 'manual' })).resolves.toMatchObject({ status: 'failed' })
  })

  it('does not throw when listing the canaries fails, and opens no run', async () => {
    h.listCanaries.mockRejectedValue(new Error('db down'))
    const summary = await runCanaries(ORG, { trigger: 'sync' })
    expect(summary).toEqual({ runId: null, status: 'failed', total: 0, passed: 0, failed: 0, errored: 0, reason: 'Something went wrong while checking.' })
    expect(h.startCanaryRun).not.toHaveBeenCalled()
    expect(h.finishCanaryRun).not.toHaveBeenCalled()
  })

  it('does not throw when opening the run fails', async () => {
    h.listCanaries.mockResolvedValue([canary(1, 'one')])
    h.startCanaryRun.mockRejectedValue(new Error('db down'))
    await expect(runCanaries(ORG, { trigger: 'sync' })).resolves.toMatchObject({ runId: null, status: 'failed' })
    expect(h.finishCanaryRun).not.toHaveBeenCalled()
  })

  it('records the run as failed when the provider check fails for another reason', async () => {
    h.listCanaries.mockResolvedValue([canary(1, 'one')])
    h.assertEmbeddingAvailable.mockRejectedValue(new Error('settings unreadable'))
    expect(await runCanaries(ORG, { trigger: 'manual' })).toMatchObject({ status: 'failed', runId: RUN })
    expect(h.finishCanaryRun).toHaveBeenCalledWith(RUN, ORG, expect.objectContaining({ status: 'failed' }))
    expect(h.embedText).not.toHaveBeenCalled()
  })
})
