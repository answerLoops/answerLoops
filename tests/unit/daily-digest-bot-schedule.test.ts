import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { transformSync } from 'esbuild'
import {
  DIGEST_MIN_DELAY_MS,
  DIGEST_RETRY_DELAY_MS,
  DIGEST_RETRY_WINDOW_MS,
  nextDigestRunDelayMs,
} from '../../bot/daily-digest-schedule'

/**
 * The bot's daily email schedule: one call to POST /api/digest/run at 08:45
 * New York time each day and at startup, a retry 5 minutes after a call that
 * failed or left work, retries only within 3 hours of that day's 08:45, and
 * never two calls at once.
 *
 * The delay decision is a pure function, tested directly. The loop itself is
 * cut out of bot/index.ts (the bot cannot be imported in vitest: it logs in to
 * chat platforms on load) and run against a fake fetch, logger and timer.
 */

const MIN = 60 * 1000
const HOUR = 60 * MIN
const at = (iso: string) => new Date(iso)
const ok = (retryPending: boolean) => ({ ok: true as const, retryPending })
const failed = { ok: false as const }

// 7 Dec 2026: 8:45 EST is 13:45Z. 8 Dec 8:45 is 13:45Z too.
const DEC_07_0845 = at('2026-12-07T13:45:00Z')
const DEC_08_0845 = at('2026-12-08T13:45:00Z')

describe('nextDigestRunDelayMs', () => {
  it('waits for the next 8:45 after a run that finished everything', () => {
    const startedAt = at('2026-12-07T13:45:00Z')
    const now = at('2026-12-07T13:46:00Z')
    expect(nextDigestRunDelayMs({ now, startedAt, outcome: ok(false) })).toBe(DEC_08_0845.getTime() - now.getTime())
  })

  it('calls again straight away when a call started just before 8:45 and finished after it', () => {
    // A timer that fires a millisecond early: the call starts at 8:44:59.999.
    const startedAt = new Date(DEC_07_0845.getTime() - 1)
    const now = new Date(DEC_07_0845.getTime() + 50)
    expect(nextDigestRunDelayMs({ now, startedAt, outcome: ok(false) })).toBe(DIGEST_MIN_DELAY_MS)
    expect(DIGEST_MIN_DELAY_MS).toBe(2000)
  })

  it('calls again straight away when a startup call at 8:44 fails at 8:46', () => {
    const startedAt = new Date(DEC_07_0845.getTime() - MIN)
    const now = new Date(DEC_07_0845.getTime() + MIN)
    expect(nextDigestRunDelayMs({ now, startedAt, outcome: failed })).toBe(DIGEST_MIN_DELAY_MS)
  })

  it('still waits until tomorrow after a normal call started just after 8:45', () => {
    const startedAt = new Date(DEC_07_0845.getTime() + 5)
    const now = new Date(DEC_07_0845.getTime() + 40 * 1000)
    expect(nextDigestRunDelayMs({ now, startedAt, outcome: ok(false) })).toBe(DEC_08_0845.getTime() - now.getTime())
  })

  it('never returns less than the minimum delay, even when the clock ran far ahead during the call', () => {
    const startedAt = DEC_07_0845
    const now = new Date(DEC_08_0845.getTime() + HOUR)
    expect(nextDigestRunDelayMs({ now, startedAt, outcome: ok(false) })).toBe(DIGEST_MIN_DELAY_MS)
  })

  it('comes back in 5 minutes when the run left work', () => {
    const startedAt = at('2026-12-07T13:45:00Z')
    expect(nextDigestRunDelayMs({ now: at('2026-12-07T13:46:30Z'), startedAt, outcome: ok(true) })).toBe(
      DIGEST_RETRY_DELAY_MS,
    )
    expect(DIGEST_RETRY_DELAY_MS).toBe(5 * MIN)
  })

  it('comes back in 5 minutes when the call failed', () => {
    const startedAt = at('2026-12-07T14:00:00Z')
    expect(nextDigestRunDelayMs({ now: at('2026-12-07T14:02:00Z'), startedAt, outcome: failed })).toBe(
      DIGEST_RETRY_DELAY_MS,
    )
  })

  it('still retries a call made exactly 3 hours after 8:45', () => {
    const startedAt = new Date(DEC_07_0845.getTime() + DIGEST_RETRY_WINDOW_MS)
    expect(DIGEST_RETRY_WINDOW_MS).toBe(3 * HOUR)
    expect(nextDigestRunDelayMs({ now: new Date(startedAt.getTime() + MIN), startedAt, outcome: failed })).toBe(
      DIGEST_RETRY_DELAY_MS,
    )
  })

  it('stops retrying once a call is made more than 3 hours after 8:45, and waits for tomorrow', () => {
    const startedAt = new Date(DEC_07_0845.getTime() + DIGEST_RETRY_WINDOW_MS + 1000)
    const now = new Date(startedAt.getTime() + MIN)
    for (const outcome of [failed, ok(true)]) {
      expect(nextDigestRunDelayMs({ now, startedAt, outcome })).toBe(DEC_08_0845.getTime() - now.getTime())
    }
  })

  it('measures the cap from when the call was made, not when it finished', () => {
    // Made at 11:44, finished at 11:46 after a slow sweep: still retried.
    const startedAt = new Date(DEC_07_0845.getTime() + DIGEST_RETRY_WINDOW_MS - MIN)
    const now = new Date(DEC_07_0845.getTime() + DIGEST_RETRY_WINDOW_MS + MIN)
    expect(nextDigestRunDelayMs({ now, startedAt, outcome: ok(true) })).toBe(DIGEST_RETRY_DELAY_MS)
  })

  it('does not retry a startup call made before 8:45; it waits for 8:45 that day', () => {
    // 07:00 EST: the last 8:45 was yesterday's, far more than 3 hours ago.
    const startedAt = at('2026-12-07T12:00:00Z')
    const now = at('2026-12-07T12:00:05Z')
    expect(nextDigestRunDelayMs({ now, startedAt, outcome: failed })).toBe(DEC_07_0845.getTime() - now.getTime())
  })

  it('waits for the next 8:45 after a late evening startup call, whatever it returned', () => {
    const startedAt = at('2026-12-08T03:00:00Z') // 22:00 EST on 7 Dec
    const now = at('2026-12-08T03:00:10Z')
    for (const outcome of [failed, ok(true), ok(false)]) {
      expect(nextDigestRunDelayMs({ now, startedAt, outcome })).toBe(DEC_08_0845.getTime() - now.getTime())
    }
  })

  it('goes to the next day across the spring-forward change: 23 hours from 8:45 EST to 8:45 EDT', () => {
    const startedAt = at('2026-03-07T13:45:00Z')
    const now = startedAt
    expect(nextDigestRunDelayMs({ now, startedAt, outcome: ok(false) })).toBe(23 * HOUR)
  })

  it('goes to the next day across the fall-back change: 25 hours from 8:45 EDT to 8:45 EST', () => {
    const startedAt = at('2026-10-31T12:45:00Z')
    const now = startedAt
    expect(nextDigestRunDelayMs({ now, startedAt, outcome: ok(false) })).toBe(25 * HOUR)
  })

  it('a day of retries ends: following the delays from 8:45 with every call failing reaches tomorrow', () => {
    let startedAt = DEC_07_0845
    let calls = 0
    for (;;) {
      calls += 1
      const now = new Date(startedAt.getTime() + 30 * 1000)
      const delay = nextDigestRunDelayMs({ now, startedAt, outcome: failed })
      const next = new Date(now.getTime() + delay)
      if (delay !== DIGEST_RETRY_DELAY_MS) {
        expect(next).toEqual(DEC_08_0845)
        break
      }
      startedAt = next
      expect(calls).toBeLessThan(100)
    }
    // A call every 5.5 minutes for 3 hours, then one more past the cap.
    expect(calls).toBeGreaterThan(30)
    expect(calls).toBeLessThan(40)
  })
})

// --- the loop in bot/index.ts ----------------------------------------------

const bot = fs.readFileSync(path.join(process.cwd(), 'bot/index.ts'), 'utf-8')

function sliceSchedule(): string {
  const sliceStart = bot.indexOf('const DAILY_DIGEST_REQUEST_TIMEOUT_MS')
  const fnStart = bot.indexOf('function startDailyDigestSchedule')
  expect(sliceStart).toBeGreaterThan(-1)
  expect(fnStart).toBeGreaterThan(sliceStart)
  const end = bot.indexOf('\n}\n', fnStart)
  return bot.slice(sliceStart, end + 3)
}

const js = transformSync(sliceSchedule(), { loader: 'ts' }).code

const logger = { warn: vi.fn(), error: vi.fn(), info: vi.fn() }
let fetchMock: ReturnType<typeof vi.fn>
let timers: { fn: () => void; ms: number; cleared: boolean }[]
let timeoutSpy: ReturnType<typeof vi.spyOn>
let decide: ReturnType<typeof vi.fn>

function start(env: { BOT_SECRET?: string; BOT_TARGET_URL?: string }) {
  const saved = { s: process.env.BOT_SECRET, t: process.env.BOT_TARGET_URL }
  if (env.BOT_SECRET === undefined) delete process.env.BOT_SECRET
  else process.env.BOT_SECRET = env.BOT_SECRET
  if (env.BOT_TARGET_URL === undefined) delete process.env.BOT_TARGET_URL
  else process.env.BOT_TARGET_URL = env.BOT_TARGET_URL
  try {
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    new Function('logger', 'MOD', 'fetch', 'setTimeout', 'clearTimeout', 'nextDigestRunDelayMs', `${js}\nstartDailyDigestSchedule()`)(
      logger,
      'bot',
      fetchMock,
      (fn: () => void, ms: number) => {
        const timer = { fn, ms, cleared: false }
        timers.push(timer)
        return timer
      },
      (timer: { cleared: boolean }) => {
        timer.cleared = true
      },
      decide,
    )
  } finally {
    if (saved.s === undefined) delete process.env.BOT_SECRET
    else process.env.BOT_SECRET = saved.s
    if (saved.t === undefined) delete process.env.BOT_TARGET_URL
    else process.env.BOT_TARGET_URL = saved.t
  }
}
const flush = () => new Promise((r) => setTimeout(r, 0))
const answer = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body })
const liveTimers = () => timers.filter((t) => !t.cleared)

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(at('2026-12-07T13:45:00Z'))
  fetchMock = vi.fn().mockResolvedValue(answer({ ok: true, retryPending: false }))
  timers = []
  decide = vi.fn(nextDigestRunDelayMs)
  logger.warn.mockClear()
  logger.error.mockClear()
  timeoutSpy = vi.spyOn(AbortSignal, 'timeout')
})
afterEach(() => {
  timeoutSpy.mockRestore()
  vi.useRealTimers()
})

describe('bot daily email schedule', () => {
  it('is started from main() right after the trial reminder sweep, once', () => {
    const trial = bot.lastIndexOf('\n  startTrialReminderSweep()')
    const digest = bot.lastIndexOf('\n  startDailyDigestSchedule()')
    expect(trial).toBeGreaterThan(-1)
    expect(digest).toBeGreaterThan(trial)
    expect(bot.slice(trial, digest).trim()).toBe('startTrialReminderSweep()')
    expect(bot.match(/\n\s*startDailyDigestSchedule\(\)/g)).toHaveLength(1)
  })

  it('uses the shared send-time code, not a copy', () => {
    expect(bot).toContain("from './daily-digest-schedule'")
    const scheduleModule = fs.readFileSync(path.join(process.cwd(), 'bot/daily-digest-schedule.ts'), 'utf-8')
    expect(scheduleModule).toContain("from '../lib/digest/schedule'")
  })

  it('calls the run route once at startup with the bot secret and a two-minute timeout', async () => {
    start({ BOT_SECRET: '<bot-secret>', BOT_TARGET_URL: 'https://app.example.test' })
    await flush()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('https://app.example.test/api/digest/run')
    expect(init.method).toBe('POST')
    expect(init.headers).toEqual({ Authorization: 'Bearer <bot-secret>' })
    expect(timeoutSpy).toHaveBeenCalledWith(2 * 60 * 1000)
    expect(init.signal).toBeInstanceOf(AbortSignal)
  })

  it('falls back to localhost:3000 when no target url is configured', async () => {
    start({ BOT_SECRET: '<bot-secret>' })
    await flush()
    expect(fetchMock.mock.calls[0][0]).toBe('http://localhost:3000/api/digest/run')
  })

  it('does nothing at all without BOT_SECRET, since the route would only answer 401', async () => {
    start({})
    await flush()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(timers).toEqual([])
  })

  it('sleeps until the next 8:45 after a run with nothing left, using one timer', async () => {
    start({ BOT_SECRET: '<bot-secret>' })
    await flush()
    expect(decide).toHaveBeenCalledWith({
      now: at('2026-12-07T13:45:00Z'),
      startedAt: at('2026-12-07T13:45:00Z'),
      outcome: { ok: true, retryPending: false },
    })
    expect(liveTimers()).toHaveLength(1)
    expect(liveTimers()[0].ms).toBe(24 * HOUR)
  })

  it('comes back in 5 minutes when the run reports retryPending, then sleeps until tomorrow once done', async () => {
    fetchMock.mockResolvedValueOnce(answer({ ok: true, retryPending: true }))
    start({ BOT_SECRET: '<bot-secret>' })
    await flush()
    expect(liveTimers()).toHaveLength(1)
    expect(liveTimers()[0].ms).toBe(5 * MIN)

    vi.setSystemTime(at('2026-12-07T13:50:00Z'))
    liveTimers()[0].fn()
    await flush()
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(liveTimers()).toHaveLength(1)
    expect(liveTimers()[0].ms).toBe(DEC_08_0845.getTime() - at('2026-12-07T13:50:00Z').getTime())
  })

  it('treats only a literal true as retryPending', async () => {
    fetchMock.mockResolvedValueOnce(answer({ ok: true, retryPending: 'yes' }))
    start({ BOT_SECRET: '<bot-secret>' })
    await flush()
    expect(decide.mock.calls[0][0].outcome).toEqual({ ok: true, retryPending: false })
  })

  it('logs a non-2xx answer and retries in 5 minutes', async () => {
    fetchMock.mockResolvedValueOnce(answer({ error: 'Internal server error' }, 500))
    start({ BOT_SECRET: '<bot-secret>' })
    await flush()
    expect(logger.warn).toHaveBeenCalledWith('daily email run: request failed', expect.objectContaining({ status: 500 }))
    expect(decide.mock.calls[0][0].outcome).toEqual({ ok: false })
    expect(liveTimers()[0].ms).toBe(5 * MIN)
  })

  it('swallows a network failure, logs it and retries in 5 minutes', async () => {
    fetchMock.mockRejectedValueOnce(new Error('connect ECONNREFUSED'))
    start({ BOT_SECRET: '<bot-secret>' })
    await flush()
    expect(logger.error).toHaveBeenCalledWith('daily email run failed', expect.objectContaining({ error: expect.any(Error) }))
    expect(liveTimers()[0].ms).toBe(5 * MIN)

    liveTimers()[0].fn()
    await flush()
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('treats an unreadable body as a failed call', async () => {
    fetchMock.mockResolvedValueOnce({ ok: true, status: 200, json: async () => { throw new SyntaxError('bad json') } })
    start({ BOT_SECRET: '<bot-secret>' })
    await flush()
    expect(decide.mock.calls[0][0].outcome).toEqual({ ok: false })
    expect(liveTimers()[0].ms).toBe(5 * MIN)
  })

  it('stops retrying more than 3 hours after 8:45 and waits for the next day', async () => {
    vi.setSystemTime(at('2026-12-07T16:46:00Z')) // 11:46 EST
    fetchMock.mockRejectedValue(new Error('connect ECONNREFUSED'))
    start({ BOT_SECRET: '<bot-secret>' })
    await flush()
    expect(liveTimers()[0].ms).toBe(DEC_08_0845.getTime() - at('2026-12-07T16:46:00Z').getTime())
  })

  it('never overlaps: a second fire while a run is in flight does nothing and schedules nothing', async () => {
    fetchMock.mockResolvedValueOnce(answer({ ok: true, retryPending: true }))
    start({ BOT_SECRET: '<bot-secret>' })
    await flush()
    const retry = liveTimers()[0]

    let release!: () => void
    fetchMock.mockImplementationOnce(
      () => new Promise((r) => { release = () => r(answer({ ok: true, retryPending: false })) }),
    )
    retry.fn()
    retry.fn()
    await flush()
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(timers).toHaveLength(1)

    release()
    await flush()
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(timers).toHaveLength(2)
    expect(liveTimers()).toHaveLength(1)
  })
})
