import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// A browser's EventSource gives up for good on any non-200 answer, so a refused
// SSE stream means live updates silently stop in that tab. The route logs each
// refusal with its reason so that is visible from the server. These tests pin
// the message, level and fields of each refusal, and that the logged fields
// never carry the user key (which can be an email address).

const USER_ID = 4242
const USER_EMAIL = 'someone@example.com'
const ORG_ID = 903

const { postgresFactory, auth, directUrl, acquireStreamSlot, logger } = vi.hoisted(() => {
  const factory = vi.fn(() => {
    const sql = () => {}
    Object.assign(sql, { unsafe: vi.fn(async () => []), end: vi.fn(async () => {}) })
    return sql
  })
  return {
    postgresFactory: factory,
    auth: vi.fn(),
    directUrl: vi.fn(),
    acquireStreamSlot: vi.fn(),
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  }
})

vi.mock('postgres', () => ({ default: postgresFactory }))
vi.mock('@/auth', () => ({ auth }))
vi.mock('@/lib/db/direct-url', () => ({ getDirectDatabaseUrl: directUrl }))
vi.mock('@/lib/logger', () => ({ logger }))
vi.mock('@/lib/live-events-limits', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/live-events-limits')>()
  return { ...actual, acquireStreamSlot }
})

import { GET } from '@/app/api/events/stream/route'
import * as limits from '@/lib/live-events-limits'

const open = () => GET(new Request('https://app.example.com/api/events/stream') as never)

const signedIn = () => ({ user: { id: USER_ID, email: USER_EMAIL }, orgId: ORG_ID })

/** Every logger call, at any level, whose message is the refusal message. */
function refusalCalls() {
  return (['debug', 'info', 'warn', 'error'] as const).flatMap((level) =>
    logger[level].mock.calls
      .filter(([msg]) => msg === 'SSE stream refused')
      .map(([, fields]) => ({ level, fields: fields as Record<string, unknown> })),
  )
}

function expectNoUserIdentity(fields: Record<string, unknown>) {
  const serialized = JSON.stringify(fields)
  expect(serialized).not.toContain(String(USER_ID))
  expect(serialized).not.toContain(USER_EMAIL)
  for (const key of ['userKey', 'userId', 'user', 'email', 'id']) {
    expect(fields, `refusal log must not include "${key}"`).not.toHaveProperty(key)
  }
}

describe('GET /api/events/stream — refusal logging', () => {
  const opened: Response[] = []

  beforeEach(async () => {
    vi.clearAllMocks()
    auth.mockResolvedValue(signedIn())
    directUrl.mockReturnValue('postgres://user@localhost:5432/db')
    const actual = await vi.importActual<typeof import('@/lib/live-events-limits')>('@/lib/live-events-limits')
    acquireStreamSlot.mockImplementation(actual.acquireStreamSlot)
  })

  afterEach(async () => {
    for (const res of opened.splice(0)) await res.body?.cancel()
  })

  it('logs an unauthenticated refusal at debug with the 401 reason and no user identity', async () => {
    auth.mockResolvedValue(null)

    const res = await open()

    expect(res.status).toBe(401)
    expect(logger.debug).toHaveBeenCalledTimes(1)
    expect(logger.debug).toHaveBeenCalledWith('SSE stream refused', {
      module: 'sse',
      reason: 'unauthenticated',
      status: 401,
    })
    expect(logger.warn).not.toHaveBeenCalled()
    expect(refusalCalls()).toHaveLength(1)
    expectNoUserIdentity(refusalCalls()[0].fields)
  })

  it('also logs a session with no user as unauthenticated', async () => {
    auth.mockResolvedValue({ orgId: ORG_ID })

    const res = await open()

    expect(res.status).toBe(401)
    expect(logger.debug).toHaveBeenCalledExactlyOnceWith('SSE stream refused', {
      module: 'sse',
      reason: 'unauthenticated',
      status: 401,
    })
  })

  it('logs a missing direct database URL at warn with the org and the 503 reason', async () => {
    directUrl.mockReturnValue(undefined)

    const res = await open()

    expect(res.status).toBe(503)
    expect(logger.warn).toHaveBeenCalledTimes(1)
    expect(logger.warn).toHaveBeenCalledWith('SSE stream refused', {
      module: 'sse',
      orgId: ORG_ID,
      reason: 'database not configured',
      status: 503,
    })
    expect(refusalCalls()).toHaveLength(1)
    expectNoUserIdentity(refusalCalls()[0].fields)
    expect(acquireStreamSlot).not.toHaveBeenCalled()
    expect(postgresFactory).not.toHaveBeenCalled()
  })

  it('logs a refused stream slot at warn with the org and the 429 reason', async () => {
    acquireStreamSlot.mockReturnValue(null)

    const res = await open()

    expect(res.status).toBe(429)
    expect(res.headers.get('Retry-After')).toBe('30')
    expect(logger.warn).toHaveBeenCalledTimes(1)
    expect(logger.warn).toHaveBeenCalledWith('SSE stream refused', {
      module: 'sse',
      orgId: ORG_ID,
      reason: 'too many open streams',
      status: 429,
    })
    expect(refusalCalls()).toHaveLength(1)
    expectNoUserIdentity(refusalCalls()[0].fields)
    expect(postgresFactory).not.toHaveBeenCalled()
  })

  it('logs the 429 refusal once the real per-user cap is reached, still without the user key', async () => {
    for (let i = 0; i < limits.MAX_STREAMS_PER_USER; i++) {
      const res = await open()
      expect(res.status).toBe(200)
      opened.push(res)
    }
    expect(refusalCalls()).toHaveLength(0)

    const refused = await open()

    expect(refused.status).toBe(429)
    expect(logger.warn).toHaveBeenCalledExactlyOnceWith('SSE stream refused', {
      module: 'sse',
      orgId: ORG_ID,
      reason: 'too many open streams',
      status: 429,
    })
    expectNoUserIdentity(refusalCalls()[0].fields)
  })

  it('does not log a refusal when the stream is admitted', async () => {
    const res = await open()
    opened.push(res)

    expect(res.status).toBe(200)
    expect(acquireStreamSlot).toHaveBeenCalledTimes(1)
    expect(refusalCalls()).toHaveLength(0)
  })
})
