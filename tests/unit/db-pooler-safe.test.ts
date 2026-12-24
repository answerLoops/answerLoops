import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const postgresMock = vi.hoisted(() => vi.fn(() => ({})))
vi.mock('postgres', () => ({ default: postgresMock }))
vi.mock('drizzle-orm/postgres-js', () => ({ drizzle: vi.fn(() => ({})) }))

describe('database client behind a transaction pooler', () => {
  const saved = process.env.DATABASE_URL
  beforeEach(() => {
    vi.resetModules()
    postgresMock.mockClear()
    delete (globalThis as { __communityPg?: unknown }).__communityPg
    process.env.DATABASE_URL = 'postgres://<user>:<password>@<pooler-host>:6543/postgres'
  })
  afterEach(() => {
    if (saved === undefined) delete process.env.DATABASE_URL
    else process.env.DATABASE_URL = saved
    delete (globalThis as { __communityPg?: unknown }).__communityPg
  })

  it('turns prepared statements off, so a pooler cannot lose them between queries', async () => {
    const { getDb } = await import('@/lib/db/drizzle')
    getDb()
    expect(postgresMock).toHaveBeenCalledTimes(1)
    const options = (postgresMock.mock.calls[0] as unknown as [string, Record<string, unknown>])[1]
    expect(options.prepare).toBe(false)
  })

  it('opens one pool and reuses it', async () => {
    const { getDb } = await import('@/lib/db/drizzle')
    getDb()
    getDb()
    expect(postgresMock).toHaveBeenCalledTimes(1)
  })

  it('refuses to start without DATABASE_URL', async () => {
    delete process.env.DATABASE_URL
    const { getDb } = await import('@/lib/db/drizzle')
    expect(() => getDb()).toThrow('DATABASE_URL is not set')
  })
})
