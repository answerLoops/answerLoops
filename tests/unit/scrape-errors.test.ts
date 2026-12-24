import { describe, it, expect, vi, beforeEach } from 'vitest'
import { SdkError } from '@mendable/firecrawl-js'

const warn = vi.hoisted(() => vi.fn())
vi.mock('@/lib/logger', () => ({ logger: { warn, info: vi.fn(), error: vi.fn(), debug: vi.fn() } }))

import { logScrapeError, isScrapeRateLimit, isScrapeTemporarilyUnavailable } from '@/lib/ingest/scrape-errors'

beforeEach(() => warn.mockClear())

describe('logScrapeError', () => {
  it('logs only the name, status, code and ids for an SDK error', () => {
    const err = new SdkError('boom with a body', 502, 'UPSTREAM', { page: 'secret' }, 'job-1', 'charge-1')
    logScrapeError(err, { orgId: 7, siteId: 3, seq: 2, stage: 'crawl' })

    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0][1]).toEqual({
      module: 'ingest/scrape-errors',
      name: err.name,
      status: 502,
      code: 'UPSTREAM',
      orgId: 7,
      siteId: 3,
      seq: 2,
      stage: 'crawl',
    })
    expect(JSON.stringify(warn.mock.calls[0])).not.toMatch(/boom|secret|charge-1/)
  })

  it('logs only the name and ids for a plain error', () => {
    logScrapeError(new Error('private message'), { orgId: 7, stage: 'map' })

    expect(warn.mock.calls[0][1]).toEqual({
      module: 'ingest/scrape-errors',
      name: 'Error',
      orgId: 7,
      stage: 'map',
    })
    expect(JSON.stringify(warn.mock.calls[0])).not.toContain('private message')
  })
})

describe('isScrapeRateLimit', () => {
  it('is true for a 429 SDK error', () => {
    expect(isScrapeRateLimit(new SdkError('x', 429))).toBe(true)
  })
  it('is false for a 500 SDK error', () => {
    expect(isScrapeRateLimit(new SdkError('x', 500))).toBe(false)
  })
  it('is false for a plain error', () => {
    expect(isScrapeRateLimit(new Error('x'))).toBe(false)
  })
})

describe('isScrapeTemporarilyUnavailable', () => {
  it('is true when the service did not answer (no status)', () => {
    expect(isScrapeTemporarilyUnavailable(new SdkError('network'))).toBe(true)
  })
  it.each([429, 500, 502, 503])('is true for a %i answer', (status) => {
    expect(isScrapeTemporarilyUnavailable(new SdkError('x', status))).toBe(true)
  })
  it.each([400, 401, 402, 404])('is false for a %i answer, which a retry will not fix', (status) => {
    expect(isScrapeTemporarilyUnavailable(new SdkError('x', status))).toBe(false)
  })
  it('is false for an error that did not come from the scraping client', () => {
    expect(isScrapeTemporarilyUnavailable(new Error('x'))).toBe(false)
  })
})
