import { beforeEach, describe, expect, it, vi } from 'vitest'

// POST /api/digest/run: the bot's daily email schedule calls it with
// BOT_SECRET. It runs one sweep and returns the counts and retryPending, so the
// bot knows whether to come back soon.

const h = vi.hoisted(() => ({
  isPlatformBotRequest: vi.fn(),
  runDailyDigests: vi.fn(),
  loggerError: vi.fn(),
}))

vi.mock('@/lib/http/bearer-auth', () => ({ isPlatformBotRequest: h.isPlatformBotRequest }))
vi.mock('@/lib/digest/run', () => ({ runDailyDigests: h.runDailyDigests }))
vi.mock('@/lib/logger', () => ({ logger: { error: h.loggerError, warn: vi.fn(), info: vi.fn(), debug: vi.fn() } }))

const { POST } = await import('@/app/api/digest/run/route')

const request = () =>
  new Request('https://app.example.test/api/digest/run', {
    method: 'POST',
    headers: { Authorization: 'Bearer <bot-secret>' },
  })

beforeEach(() => {
  vi.clearAllMocks()
})

describe('POST /api/digest/run', () => {
  it('answers 401 without the bot secret and runs nothing', async () => {
    h.isPlatformBotRequest.mockReturnValue(false)
    const res = await POST(request())
    expect(res.status).toBe(401)
    expect(h.runDailyDigests).not.toHaveBeenCalled()
  })

  it('checks the request it was given', async () => {
    h.isPlatformBotRequest.mockReturnValue(false)
    const req = request()
    await POST(req)
    expect(h.isPlatformBotRequest).toHaveBeenCalledWith(req)
  })

  it('runs one sweep at the current time and returns its result with 200', async () => {
    h.isPlatformBotRequest.mockReturnValue(true)
    const result = { claimed: 2, built: 1, sent: 3, failed: 1, skipped: 0, retryPending: true }
    h.runDailyDigests.mockResolvedValue(result)
    const before = Date.now()

    const res = await POST(request())

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true, ...result })
    expect(h.runDailyDigests).toHaveBeenCalledTimes(1)
    const [now] = h.runDailyDigests.mock.calls[0]
    expect(now).toBeInstanceOf(Date)
    expect(now.getTime()).toBeGreaterThanOrEqual(before)
    expect(now.getTime()).toBeLessThanOrEqual(Date.now())
  })

  it('passes retryPending false through as false', async () => {
    h.isPlatformBotRequest.mockReturnValue(true)
    h.runDailyDigests.mockResolvedValue({ claimed: 0, built: 0, sent: 0, failed: 0, skipped: 0, retryPending: false })
    const body = await (await POST(request())).json()
    expect(body.retryPending).toBe(false)
  })

  it('answers 500 with no details when the sweep throws, and logs the error', async () => {
    h.isPlatformBotRequest.mockReturnValue(true)
    h.runDailyDigests.mockRejectedValue(new Error('connection reset'))

    const res = await POST(request())

    expect(res.status).toBe(500)
    const body = await res.json()
    expect(body).toEqual({ error: 'Internal server error' })
    expect(JSON.stringify(body)).not.toContain('connection reset')
    expect(h.loggerError).toHaveBeenCalledWith(
      'daily email run failed',
      expect.objectContaining({ module: 'api/digest/run', error: expect.any(Error) }),
    )
  })
})
