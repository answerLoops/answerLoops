import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { POST } from '@/app/api/widget/chat/route'
import { resetRecordedDailyLimitWindows } from '@/lib/widget/usage-limits'
import { widgetChatRequest, drain, userMsg } from './support/widget-chat-envelope'

/**
 * The per-workspace daily limit in app/api/widget/chat/route.ts: the owner's
 * own limit (never above the instance ceiling) is the daily counter's maximum,
 * one 'near' event and one 'reached' event are recorded per counter window for
 * the daily email (even when the count jumps past a threshold because the
 * limit was lowered), an answer over the limit gets 429, and recording runs
 * after the response and never breaks it.
 */

const VALID_TOKEN = '0a'.repeat(24)

const h = vi.hoisted(() => ({
  reserveGeneration: vi.fn(),
  releaseGeneration: vi.fn(async () => {}),
  commitDeflection: vi.fn(async () => {}),
  rateLimitShared: vi.fn(),
  getOrgByWidgetToken: vi.fn(),
  chatModel: vi.fn(),
  insert: vi.fn(),
  inserted: [] as Array<{ orgId: number; kind: string; dailyLimit: number; windowResetAt: Date }>,
  insertImpl: null as null | (() => Promise<void>),
  afterCallbacks: [] as Array<() => unknown>,
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
  dayResult: { ok: true, count: 1, resetAt: new Date('2026-12-06T00:00:00Z') } as { ok: boolean; count: number; resetAt: Date },
  hourResult: { ok: true, count: 1 } as { ok: boolean; count: number },
  streamCalls: 0,
}))

const FakeNoProviderError = vi.hoisted(() => class extends Error {})

vi.mock('@/lib/billing/usage', () => ({
  reserveGeneration: h.reserveGeneration,
  releaseGeneration: h.releaseGeneration,
  commitDeflection: h.commitDeflection,
}))
vi.mock('@/lib/ratelimit', () => ({ rateLimitShared: h.rateLimitShared }))
vi.mock('@/lib/db/queries/widgets', () => ({ getOrgByWidgetToken: h.getOrgByWidgetToken }))
vi.mock('next/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/server')>()),
  after: (fn: () => unknown) => {
    h.afterCallbacks.push(fn)
  },
}))
// The real recordWidgetDailyLimitEvent runs; only the database under it is
// faked, with the table's unique (org, kind, window) and ON CONFLICT DO NOTHING.
vi.mock('@/lib/db/drizzle', () => ({
  getDb: () => ({
    insert: (table: unknown) => {
      h.insert(table)
      return {
        values: (row: (typeof h.inserted)[number]) => ({
          onConflictDoNothing: async () => {
            if (h.insertImpl) return h.insertImpl()
            const same = (r: (typeof h.inserted)[number]) =>
              r.orgId === row.orgId && r.kind === row.kind && r.windowResetAt.getTime() === row.windowResetAt.getTime()
            if (!h.inserted.some(same)) h.inserted.push(row)
          },
        }),
      }
    },
  }),
}))
vi.mock('@/lib/logger', () => ({ logger: h.logger }))
// Any team email would go through this sender; the limit sends none.
vi.mock('@/lib/email/system', () => ({ sendSystemEmail: vi.fn(async () => true), systemEmailConfigured: () => true }))
vi.mock('@/lib/ai/models', () => ({
  chatModel: h.chatModel,
  DEFAULT_FAST_MODEL: 'fake-model',
  NoAIProviderConfiguredError: FakeNoProviderError,
}))
vi.mock('@/lib/http/origin-guard', () => ({ verifyOriginProxy: () => null }))
vi.mock('@/lib/widget/render-token', () => ({ verifyRenderToken: () => true }))
vi.mock('@/lib/http/client-ip', () => ({ clientIp: () => '203.0.113.7' }))
vi.mock('@/lib/ai/embed', () => ({ embedText: vi.fn(async () => [0.1]) }))
vi.mock('@/lib/db/queries/kb', () => ({ getWidgetKBContext: vi.fn(async () => ({ articles: [], matched: false })) }))
vi.mock('@/lib/db/queries/embeddings', () => ({
  getPriorAnswers: vi.fn(async () => []),
  getCandidateVectors: vi.fn(async () => []),
}))
vi.mock('@/lib/ai/related', () => ({ findRelated: () => [] }))
vi.mock('@/lib/ai/memory', () => ({ getWidgetChatMemory: () => ({}) }))
vi.mock('@mastra/core/agent', () => ({
  Agent: class {
    async stream(_query: string, options?: { onFinish?: () => void | Promise<void> }) {
      h.streamCalls++
      await options?.onFinish?.()
      return { fullStream: new ReadableStream({ start: (c) => c.close() }) }
    }
  },
}))

function orgWithLimit(limit: number | null) {
  return {
    id: 42,
    name: 'Acme',
    widget_token: VALID_TOKEN,
    widget_slug: null,
    plan_id: 'starter',
    widget_allowed_origins: null,
    widget_daily_answer_limit: limit,
  }
}

/** UTC midnight `days` days from now. Windows must reset in the future: the route forgets a window once it has reset. */
function utcMidnightIn(days: number): Date {
  const d = new Date()
  d.setUTCHours(24 * days, 0, 0, 0)
  return d
}

const WINDOW_1 = utcMidnightIn(1)
const WINDOW_2 = utcMidnightIn(2)

/** Runs the work the route scheduled for after the response. */
async function runAfter() {
  const callbacks = h.afterCallbacks.splice(0)
  for (const fn of callbacks) await fn()
}

/** One request with the given daily count: answered (and drained) or refused, then its after-work run. */
async function askAt(count: number, limit: number, resetAt = WINDOW_1) {
  h.getOrgByWidgetToken.mockResolvedValue(orgWithLimit(limit))
  h.dayResult = { ok: count <= limit, count, resetAt }
  const res = await ask()
  if (res.status === 200) await drain(res)
  await runAfter()
  return res
}

const row = (kind: 'near' | 'reached', dailyLimit: number, windowResetAt = WINDOW_1) => ({ orgId: 42, kind, dailyLimit, windowResetAt })

function ask() {
  return POST(widgetChatRequest({ widgetToken: VALID_TOKEN, visitorId: 'v', messages: [userMsg('how do I install?')] }))
}

/** The max the route passed for the workspace's daily counter. */
function dailyMax(): number | undefined {
  const call = h.rateLimitShared.mock.calls.find(([key]) => key === 'widget-org-day:42')
  return call?.[1]
}

beforeEach(() => {
  vi.clearAllMocks()
  // Only the clock is faked, held before both windows: the route's memory of a
  // recorded window is dropped once that window has ended.
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-05T12:00:00Z'))
  for (const name of [
    'WIDGET_LIMIT_PER_WORKSPACE_PER_DAY',
    'WIDGET_LIMIT_PER_WORKSPACE_PER_HOUR',
    'WIDGET_LIMIT_PER_ADDRESS_PER_MINUTE',
    'WIDGET_LIMIT_PER_WIDGET_PER_MINUTE',
    'WIDGET_LIMIT_PER_VISITOR_PER_MINUTE',
  ]) {
    vi.stubEnv(name, '')
  }
  h.streamCalls = 0
  h.dayResult = { ok: true, count: 1, resetAt: WINDOW_1 }
  h.hourResult = { ok: true, count: 1 }
  h.rateLimitShared.mockImplementation(async (key: string) => {
    if (key.startsWith('widget-org-day:')) return h.dayResult
    if (key.startsWith('widget-org-hour:')) return h.hourResult
    return { ok: true, count: 1 }
  })
  h.getOrgByWidgetToken.mockResolvedValue(orgWithLimit(null))
  h.reserveGeneration.mockResolvedValue({ granted: true, generationId: 7 })
  h.chatModel.mockResolvedValue({ id: 'fake-model' })
  h.inserted = []
  h.insertImpl = null
  h.afterCallbacks = []
  resetRecordedDailyLimitWindows()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

describe('widget chat: which daily limit applies', () => {
  it('uses the instance ceiling when the owner set no limit', async () => {
    const res = await ask()
    expect(res.status).toBe(200)
    await drain(res)
    expect(dailyMax()).toBe(3_000)
  })

  it("uses the owner's own limit as the daily maximum", async () => {
    h.getOrgByWidgetToken.mockResolvedValue(orgWithLimit(250))
    await drain(await ask())
    expect(dailyMax()).toBe(250)
    expect(h.rateLimitShared).toHaveBeenCalledWith('widget-org-day:42', 250, 24 * 60 * 60_000)
  })

  it("never goes above the instance ceiling, even when the owner's stored limit is higher", async () => {
    vi.stubEnv('WIDGET_LIMIT_PER_WORKSPACE_PER_DAY', '1000')
    h.getOrgByWidgetToken.mockResolvedValue(orgWithLimit(2_000))
    await drain(await ask())
    expect(dailyMax()).toBe(1_000)
  })

  it('uses the configured hourly limit', async () => {
    vi.stubEnv('WIDGET_LIMIT_PER_WORKSPACE_PER_HOUR', '75')
    await drain(await ask())
    expect(h.rateLimitShared).toHaveBeenCalledWith('widget-org-hour:42', 75, 60 * 60_000)
  })
})

describe('widget chat: limit events for the daily email', () => {
  it("records one 'near' event on the answer that reaches 80% of the limit, after the response", async () => {
    h.getOrgByWidgetToken.mockResolvedValue(orgWithLimit(100))
    h.dayResult = { ok: true, count: 80, resetAt: WINDOW_1 }
    const res = await ask()
    expect(res.status).toBe(200)
    await drain(res)
    // Nothing is written until the response is done.
    expect(h.insert).not.toHaveBeenCalled()
    await runAfter()
    expect(h.inserted).toEqual([row('near', 100)])
  })

  it("records 'reached' on the answer that reaches the limit, and still answers it", async () => {
    await askAt(80, 100)
    const res = await askAt(100, 100)
    expect(res.status).toBe(200)
    expect(h.inserted).toEqual([row('near', 100), row('reached', 100)])
    expect(h.streamCalls).toBe(2)
  })

  it('uses the instance ceiling for the alert points when the owner set no limit', async () => {
    h.dayResult = { ok: true, count: 2_400, resetAt: WINDOW_1 }
    await drain(await ask())
    await runAfter()
    expect(h.inserted).toEqual([row('near', 3_000)])
  })

  it.each([1, 50, 79])('records nothing at a count of %i', async (count) => {
    await askAt(count, 100)
    expect(h.insert).not.toHaveBeenCalled()
  })

  it("records 'reached' when a lowered limit makes the count jump past it", async () => {
    // 'near' was already recorded at the old limit of 1,000.
    await askAt(800, 1_000)
    expect(h.inserted).toEqual([row('near', 1_000)])
    // The owner lowers the limit to 400 at a count of 600: the next request is 601.
    const res = await askAt(601, 400)
    expect(res.status).toBe(429)
    expect(h.inserted).toEqual([row('near', 1_000), row('reached', 400)])
  })

  it("records both 'near' and 'reached' when one request jumps past both", async () => {
    await askAt(601, 400)
    expect(h.inserted).toEqual([row('near', 400), row('reached', 400)])
  })

  it('records each kind once over a day of requests, however many go past the limit', async () => {
    for (let count = 1; count <= 13; count++) await askAt(count, 10)
    expect(h.inserted).toEqual([row('near', 10), row('reached', 10)])
    // After the first write of each kind, this process skips the insert.
    expect(h.insert).toHaveBeenCalledTimes(2)
  })

  it('relies on the database to keep one row per window when another process already recorded it', async () => {
    await askAt(101, 100)
    expect(h.insert).toHaveBeenCalledTimes(2)
    // A different process has no memory of it: it tries again and the unique keeps one row each.
    resetRecordedDailyLimitWindows()
    await askAt(102, 100)
    expect(h.insert).toHaveBeenCalledTimes(4)
    expect(h.inserted).toEqual([row('near', 100), row('reached', 100)])
  })

  it('records again in a new window', async () => {
    await askAt(100, 100, WINDOW_1)
    await askAt(100, 100, WINDOW_2)
    expect(h.inserted).toEqual([row('near', 100), row('reached', 100), row('near', 100, WINDOW_2), row('reached', 100, WINDOW_2)])
  })

  it("records no new 'reached' when the limit is raised after it in the same window", async () => {
    await askAt(100, 100)
    // Raised to 200: the day is near the new limit, then reaches it.
    await askAt(160, 200)
    await askAt(200, 200)
    expect(h.inserted).toEqual([row('near', 100), row('reached', 100)])
  })

  it('sends no email when the limit is crossed', async () => {
    const { sendSystemEmail } = await import('@/lib/email/system')
    await askAt(100, 100)
    expect(sendSystemEmail).not.toHaveBeenCalled()
  })
})

describe('widget chat: over the daily limit', () => {
  it('returns 429 without reserving quota or reaching the model', async () => {
    h.getOrgByWidgetToken.mockResolvedValue(orgWithLimit(100))
    h.dayResult = { ok: false, count: 150, resetAt: WINDOW_1 }
    const res = await ask()
    expect(res.status).toBe(429)
    expect(h.reserveGeneration).not.toHaveBeenCalled()
    expect(h.streamCalls).toBe(0)
  })

  it('returns 429 when the hourly limit is spent, even if the day has room', async () => {
    h.hourResult = { ok: false, count: 501 }
    expect((await ask()).status).toBe(429)
    expect(h.reserveGeneration).not.toHaveBeenCalled()
  })
})

describe('widget chat: recording never holds up or breaks the answer', () => {
  it('answers before the event is recorded', async () => {
    h.getOrgByWidgetToken.mockResolvedValue(orgWithLimit(100))
    h.dayResult = { ok: true, count: 80, resetAt: WINDOW_1 }
    // Never settles: the route hands the write to after(), so the answer does not wait on it.
    h.insertImpl = () => new Promise(() => {})
    const res = await ask()
    expect(res.status).toBe(200)
    await drain(res)
    expect(h.streamCalls).toBe(1)
    expect(h.commitDeflection).toHaveBeenCalledWith(42, 7)
    void runAfter()
  })

  it('logs a failed write without throwing, and tries again on the next request', async () => {
    h.insertImpl = async () => {
      throw new Error('database unavailable')
    }
    const res = await askAt(100, 100)
    expect(res.status).toBe(200)
    expect(h.streamCalls).toBe(1)
    expect(h.logger.warn).toHaveBeenCalledWith(
      'widget daily limit event could not be recorded',
      expect.objectContaining({ orgId: 42, kind: 'reached', error: 'database unavailable' })
    )
    // A failed write is not remembered, so the next request records it.
    h.insertImpl = null
    await askAt(101, 100)
    expect(h.inserted).toEqual([row('near', 100), row('reached', 100)])
  })
})
