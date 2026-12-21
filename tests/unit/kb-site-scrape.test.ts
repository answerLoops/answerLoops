import { describe, it, expect, vi } from 'vitest'

vi.mock('@/lib/db/drizzle', () => ({ getDb: vi.fn() }))

import { batchSize, concurrencyFor, idempotencyKeyFor, fetchResultsPage } from '@/lib/ingest/site/scrape'

describe('scrape pacing', () => {
  it('splits the account total across running jobs, capped at 10 per host', () => {
    expect(concurrencyFor(2, { FIRECRAWL_MAX_CONCURRENCY: '40' })).toBe(10)
    expect(concurrencyFor(4, { FIRECRAWL_MAX_CONCURRENCY: '20' })).toBe(5)
    expect(concurrencyFor(9, { FIRECRAWL_MAX_CONCURRENCY: '4' })).toBe(1)
  })

  it('leaves concurrency out when it is not configured or not a number', () => {
    expect(concurrencyFor(2, {})).toBeUndefined()
    expect(concurrencyFor(2, { FIRECRAWL_MAX_CONCURRENCY: 'many' })).toBeUndefined()
    expect(concurrencyFor(2, { FIRECRAWL_MAX_CONCURRENCY: '0' })).toBeUndefined()
  })

  it('sizes a batch at ten pages per concurrent read, between 50 and 500', () => {
    expect(batchSize(undefined)).toBe(50)
    expect(batchSize(1)).toBe(50)
    expect(batchSize(10)).toBe(100)
    expect(batchSize(80)).toBe(500)
  })
})

describe('batch idempotency key', () => {
  const install = '3f2c9d1e-5b7a-4c1d-9e2f-0a1b2c3d4e5f'
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

  it('is a version-5 UUID that is the same for the same install, site and batch', () => {
    const key = idempotencyKeyFor(install, 4, 7)
    expect(key).toMatch(uuid)
    expect(idempotencyKeyFor(install, 4, 7)).toBe(key)
  })

  it('differs across batches, sites and installs', () => {
    const key = idempotencyKeyFor(install, 4, 7)
    expect(idempotencyKeyFor(install, 4, 8)).not.toBe(key)
    expect(idempotencyKeyFor(install, 5, 7)).not.toBe(key)
    expect(idempotencyKeyFor('9a8b7c6d-1111-4222-8333-444455556666', 4, 7)).not.toBe(key)
  })
})

describe('following a results link', () => {
  it('does not follow a link that points to another origin', async () => {
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    await expect(fetchResultsPage('https://evil.example.org/v2/batch/scrape/1?skip=100')).rejects.toThrow()
    expect(fetchSpy).not.toHaveBeenCalled()
    vi.unstubAllGlobals()
  })
})
