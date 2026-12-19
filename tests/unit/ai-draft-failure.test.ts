import { describe, it, expect, vi, beforeEach } from 'vitest'

// When generating a ticket's draft fails, the ticket used to stay "AI pending"
// and the stuck-ticket sweep retried it every five minutes for a day.
// recordAIDraftFailure now decides what a failure means: an error a retry
// cannot fix hands the ticket to a person straight away; one a retry might
// fix leaves it for the sweep until the retries are used up. The team is
// notified once, when the ticket is handed over. runAIAgent calls it from
// both of its failure paths.

const m = vi.hoisted(() => ({
  markAIDraftFailed: vi.fn(async (_id: number, _opts: { onlyIfRetriesExhausted: boolean }) => false),
  createNotification: vi.fn(async (..._args: unknown[]) => undefined),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

vi.mock('@/lib/db/queries/tickets', () => ({ markAIDraftFailed: m.markAIDraftFailed }))
vi.mock('@/lib/db/queries/notifications', () => ({ createNotification: m.createNotification }))
vi.mock('@/lib/logger', () => ({ logger: m.logger }))

import { recordAIDraftFailure, isRetryableDraftError } from '@/lib/ai/draft-failure'

function apiError(statusCode: number, isRetryable?: boolean) {
  return Object.assign(new Error(`provider returned ${statusCode}`), { statusCode, ...(isRetryable === undefined ? {} : { isRetryable }) })
}

beforeEach(() => vi.clearAllMocks())

describe('isRetryableDraftError', () => {
  it('treats outages, rate limits, timeouts and unknown errors as worth retrying', () => {
    expect(isRetryableDraftError(apiError(503))).toBe(true)
    expect(isRetryableDraftError(apiError(500))).toBe(true)
    expect(isRetryableDraftError(apiError(429))).toBe(true)
    expect(isRetryableDraftError(apiError(408))).toBe(true)
    expect(isRetryableDraftError(new Error('fetch failed'))).toBe(true)
    expect(isRetryableDraftError('something odd')).toBe(true)
  })

  it('treats a rejected request as final', () => {
    expect(isRetryableDraftError(apiError(401))).toBe(false)
    expect(isRetryableDraftError(apiError(400))).toBe(false)
    expect(isRetryableDraftError(apiError(404))).toBe(false)
    expect(isRetryableDraftError(Object.assign(new Error('x'), { isRetryable: false }))).toBe(false)
  })
})

describe('recordAIDraftFailure', () => {
  const base = { ticketId: 5, orgId: 1, orgTicketNumber: 7 }

  it('hands a non-retryable failure to a person at once and notifies the team', async () => {
    m.markAIDraftFailed.mockResolvedValueOnce(true)
    await recordAIDraftFailure({ ...base, error: apiError(401) })

    expect(m.markAIDraftFailed).toHaveBeenCalledWith(5, { onlyIfRetriesExhausted: false })
    expect(m.createNotification).toHaveBeenCalledTimes(1)
    expect(m.createNotification).toHaveBeenCalledWith('ai_draft_ready', expect.stringContaining('ticket #7'), 5, 1)
  })

  it('leaves a retryable failure for the sweep while retries remain, without notifying', async () => {
    m.markAIDraftFailed.mockResolvedValueOnce(false) // retries not used up yet: nothing matched
    await recordAIDraftFailure({ ...base, error: apiError(503) })

    expect(m.markAIDraftFailed).toHaveBeenCalledWith(5, { onlyIfRetriesExhausted: true })
    expect(m.createNotification).not.toHaveBeenCalled()
  })

  it('hands a retryable failure over on the last retry, and notifies once', async () => {
    m.markAIDraftFailed.mockResolvedValueOnce(true) // the last retry failed: the conditional update matched
    await recordAIDraftFailure({ ...base, error: apiError(503) })

    expect(m.markAIDraftFailed).toHaveBeenCalledWith(5, { onlyIfRetriesExhausted: true })
    expect(m.createNotification).toHaveBeenCalledTimes(1)
  })

  it('never throws, so it cannot hide the failure it is recording', async () => {
    m.markAIDraftFailed.mockRejectedValueOnce(new Error('db down'))
    await expect(recordAIDraftFailure({ ...base, error: apiError(503) })).resolves.toBeUndefined()
    expect(m.logger.error).toHaveBeenCalled()
  })
})
