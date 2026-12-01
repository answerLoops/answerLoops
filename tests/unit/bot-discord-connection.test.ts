import { describe, it, expect, vi } from 'vitest'
import {
  createDiscordConnection,
  DISCORD_NOT_CONFIGURED_MESSAGE,
  type DiscordSession,
} from '../../bot/discord-connection'

// The bot process is also the worker for knowledge-base syncs, draft retries,
// Slack polling and reminders, so whether it is on Discord is decided here,
// apart from everything else: no token means no Discord, never a crash, and a
// token saved later starts the connection.

const TOKEN_A = '<discord-token-a>'
const TOKEN_B = '<discord-token-b>'

const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve()
}

function setup(connectImpl?: (token: string) => Promise<DiscordSession>) {
  const sessions: { token: string; destroy: ReturnType<typeof vi.fn> }[] = []
  const connect = vi.fn(connectImpl ?? (async (token: string) => {
    const s = { token, destroy: vi.fn() }
    sessions.push(s)
    return s
  }))
  const timers: { fn: () => void; ms: number; cancelled: boolean }[] = []
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
  const conn = createDiscordConnection({
    connect,
    log,
    retryDelaysMs: [1000, 5000],
    schedule: (fn, ms) => {
      const t = { fn, ms, cancelled: false }
      timers.push(t)
      return t
    },
    cancel: (t) => { (t as { cancelled: boolean }).cancelled = true },
  })
  const runTimers = async () => {
    const due = timers.filter((t) => !t.cancelled)
    timers.length = 0
    for (const t of due) t.fn()
    await flush()
  }
  return { conn, connect, log, sessions, timers, runTimers }
}

describe('createDiscordConnection: no token', () => {
  it('does not connect and logs that Discord is not configured, once', () => {
    const { conn, connect, log } = setup()
    expect(conn.apply('')).toBe('not-configured')
    expect(conn.apply('')).toBe('not-configured')
    expect(conn.apply('', { authoritative: false })).toBe('not-configured')
    expect(connect).not.toHaveBeenCalled()
    expect(conn.state()).toBe('idle')
    expect(log.info).toHaveBeenCalledTimes(1)
    expect(log.info).toHaveBeenCalledWith(DISCORD_NOT_CONFIGURED_MESSAGE, expect.any(Object))
    expect(log.error).not.toHaveBeenCalled()
  })

  it('the not-configured message says background jobs keep running', () => {
    expect(DISCORD_NOT_CONFIGURED_MESSAGE).toMatch(/background jobs/)
  })
})

describe('createDiscordConnection: token present', () => {
  it('connects with the token and reaches connected', async () => {
    const { conn, connect } = setup()
    expect(conn.apply(TOKEN_A)).toBe('connecting')
    await flush()
    expect(connect).toHaveBeenCalledTimes(1)
    expect(connect).toHaveBeenCalledWith(TOKEN_A)
    expect(conn.state()).toBe('connected')
  })

  it('the same token again is a no-op', async () => {
    const { conn, connect } = setup()
    conn.apply(TOKEN_A)
    await flush()
    expect(conn.apply(TOKEN_A)).toBe('unchanged')
    expect(conn.apply(TOKEN_A, { authoritative: false })).toBe('unchanged')
    await flush()
    expect(connect).toHaveBeenCalledTimes(1)
  })

  it('never logs the token', async () => {
    const { conn, log } = setup()
    conn.apply('')
    conn.apply(TOKEN_A)
    await flush()
    conn.apply(TOKEN_B)
    conn.apply('')
    const logged = JSON.stringify([log.info.mock.calls, log.warn.mock.calls, log.error.mock.calls])
    expect(logged).not.toContain(TOKEN_A)
    expect(logged).not.toContain(TOKEN_B)
  })
})

describe('createDiscordConnection: token saved later', () => {
  it('starts the connection when a token appears after running without one', async () => {
    const { conn, connect, log } = setup()
    conn.apply('')
    expect(connect).not.toHaveBeenCalled()
    expect(conn.apply(TOKEN_A)).toBe('connecting')
    await flush()
    expect(connect).toHaveBeenCalledWith(TOKEN_A)
    expect(conn.state()).toBe('connected')
    expect(log.info).toHaveBeenCalledWith('Discord token found — connecting to Discord', expect.any(Object))
  })

  it('a token from the environment fallback still starts a connection when none exists', async () => {
    const { conn, connect } = setup()
    expect(conn.apply(TOKEN_A, { authoritative: false })).toBe('connecting')
    await flush()
    expect(connect).toHaveBeenCalledWith(TOKEN_A)
  })

  it('logs the not-configured line again after a removed token returns the process to idle', async () => {
    const { conn, log } = setup(() => Promise.reject(new Error('login failed')))
    conn.apply('')
    conn.apply(TOKEN_A)
    await flush()
    expect(conn.apply('')).toBe('not-configured')
    const notConfigured = log.info.mock.calls.filter(([m]) => m === DISCORD_NOT_CONFIGURED_MESSAGE)
    expect(notConfigured).toHaveLength(2)
  })
})

describe('createDiscordConnection: login failures', () => {
  it('logs, keeps the process up and retries with growing delays', async () => {
    const { conn, connect, log, timers, runTimers } = setup(() => Promise.reject(new Error('An invalid token was provided.')))
    conn.apply(TOKEN_A)
    await flush()
    expect(conn.state()).toBe('connecting')
    expect(log.error).toHaveBeenCalledTimes(1)
    expect(timers.map((t) => t.ms)).toEqual([1000])

    await runTimers()
    expect(connect).toHaveBeenCalledTimes(2)
    expect(timers.map((t) => t.ms)).toEqual([5000])

    await runTimers()
    expect(connect).toHaveBeenCalledTimes(3)
    expect(timers.map((t) => t.ms)).toEqual([5000]) // last delay repeats
  })

  it('a connect that throws synchronously is treated as a failed login', async () => {
    const { conn, log, timers } = setup(() => { throw new Error('boom') })
    expect(conn.apply(TOKEN_A)).toBe('connecting')
    await flush()
    expect(log.error).toHaveBeenCalledTimes(1)
    expect(timers).toHaveLength(1)
  })

  it('a corrected token replaces a failing one at once and cancels the pending retry', async () => {
    let fail = true
    const { conn, connect, timers } = setup(async (token) => {
      if (fail) throw new Error('bad token')
      return { destroy: vi.fn(), token } as DiscordSession
    })
    conn.apply(TOKEN_A)
    await flush()
    const retry = timers[0]
    fail = false
    expect(conn.apply(TOKEN_B)).toBe('connecting')
    await flush()
    expect(retry.cancelled).toBe(true)
    expect(connect).toHaveBeenLastCalledWith(TOKEN_B)
    expect(conn.state()).toBe('connected')
  })

  it('removing the token stops the retries', async () => {
    const { conn, connect, timers, runTimers } = setup(() => Promise.reject(new Error('bad token')))
    conn.apply(TOKEN_A)
    await flush()
    expect(conn.apply('')).toBe('not-configured')
    expect(timers.every((t) => t.cancelled)).toBe(true)
    await runTimers()
    expect(connect).toHaveBeenCalledTimes(1)
    expect(conn.state()).toBe('idle')
  })

  it('a failed database read never abandons or swaps a pending login', async () => {
    const { conn, connect } = setup(() => Promise.reject(new Error('bad token')))
    conn.apply(TOKEN_A)
    await flush()
    expect(conn.apply('', { authoritative: false })).toBe('unchanged')
    expect(conn.apply(TOKEN_B, { authoritative: false })).toBe('unchanged')
    expect(conn.state()).toBe('connecting')
    expect(connect).toHaveBeenCalledTimes(1)
  })
})

describe('createDiscordConnection: after a successful login', () => {
  it('a changed token is logged as needing a restart, once, and the client is kept', async () => {
    const { conn, connect, sessions, log } = setup()
    conn.apply(TOKEN_A)
    await flush()
    expect(conn.apply(TOKEN_B)).toBe('restart-required')
    expect(conn.apply(TOKEN_B)).toBe('restart-required')
    expect(log.warn).toHaveBeenCalledTimes(1)
    expect(log.warn.mock.calls[0][0]).toMatch(/restart the bot service/)
    expect(connect).toHaveBeenCalledTimes(1)
    expect(sessions[0].destroy).not.toHaveBeenCalled()
  })

  it('a removed token is logged as needing a restart and the client is kept', async () => {
    const { conn, sessions, log } = setup()
    conn.apply(TOKEN_A)
    await flush()
    expect(conn.apply('')).toBe('restart-required')
    expect(log.warn).toHaveBeenCalledTimes(1)
    expect(sessions[0].destroy).not.toHaveBeenCalled()
    expect(conn.state()).toBe('connected')
  })

  it('a failed database read is not mistaken for a removed or changed token', async () => {
    const { conn, log } = setup()
    conn.apply(TOKEN_A)
    await flush()
    expect(conn.apply('', { authoritative: false })).toBe('unchanged')
    expect(conn.apply(TOKEN_B, { authoritative: false })).toBe('unchanged')
    expect(log.warn).not.toHaveBeenCalled()
  })
})

describe('createDiscordConnection: stop', () => {
  it('logs the client out and ignores later config', async () => {
    const { conn, connect, sessions } = setup()
    conn.apply(TOKEN_A)
    await flush()
    await conn.stop()
    expect(sessions[0].destroy).toHaveBeenCalledTimes(1)
    expect(conn.state()).toBe('stopped')
    expect(conn.apply(TOKEN_B)).toBe('unchanged')
    await flush()
    expect(connect).toHaveBeenCalledTimes(1)
  })

  it('a login that finishes after stop is torn down instead of kept', async () => {
    let resolveLogin!: (s: DiscordSession) => void
    const late = { destroy: vi.fn() }
    const { conn } = setup(() => new Promise((r) => { resolveLogin = r }))
    conn.apply(TOKEN_A)
    await conn.stop()
    resolveLogin(late)
    await flush()
    expect(late.destroy).toHaveBeenCalledTimes(1)
    expect(conn.state()).toBe('stopped')
  })
})
