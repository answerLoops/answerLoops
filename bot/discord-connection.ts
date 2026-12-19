// Decides when the bot process connects to Discord, separately from the rest
// of the process. The bot service is also the worker for knowledge-base syncs,
// draft retries, Slack polling, reminders and the other sweeps in bot/index.ts,
// so a missing or broken Discord token must never stop the process: without a
// token it runs those jobs and stays off Discord, and it connects as soon as a
// token is saved (the config_changed notification calls `apply` again).
//
// Kept free of discord.js and the database so the decision can be tested on
// its own; bot/index.ts supplies `connect`, which builds the real client.

const MOD = 'bot/discord'

export const DISCORD_NOT_CONFIGURED_MESSAGE =
  'Discord is not configured — running background jobs without connecting to Discord. ' +
  'Save a Discord connection in Settings → Integrations (or set DISCORD_TOKEN and restart) to connect.'

/** Waits between failed logins with the same token; the last value repeats. */
export const DISCORD_LOGIN_RETRY_DELAYS_MS: readonly number[] = [
  30_000,
  60_000,
  2 * 60_000,
  5 * 60_000,
  10 * 60_000,
]

/** A logged-in Discord client, as far as this module needs to know. */
export interface DiscordSession {
  destroy(): Promise<void> | void
}

type LogFn = (message: string, fields?: Record<string, unknown>) => void

export interface DiscordConnectionOptions {
  /** Builds a client, wires its handlers and logs in. Rejects if the login fails. */
  connect: (token: string) => Promise<DiscordSession>
  log: { info: LogFn; warn: LogFn; error: LogFn }
  retryDelaysMs?: readonly number[]
  schedule?: (fn: () => void, ms: number) => unknown
  cancel?: (handle: unknown) => void
}

export type DiscordConnectionState = 'idle' | 'connecting' | 'connected' | 'stopped'

/**
 * What `apply` did with the token:
 * - `not-configured`: no token, so the process runs without Discord.
 * - `connecting`: a login was started with this token.
 * - `unchanged`: already using this token, or the config could not be trusted.
 * - `restart-required`: connected, but the saved token changed or was removed.
 *   A logged-in client is never swapped out from under the running process.
 */
export type DiscordApplyOutcome = 'not-configured' | 'connecting' | 'unchanged' | 'restart-required'

export interface DiscordConnection {
  /**
   * Brings the connection in line with the token from the latest config load.
   * Pass `authoritative: false` when the database read failed and the token
   * came from the environment fallback; such a token may start a connection
   * when none exists but never replaces or abandons one.
   */
  apply(token: string, opts?: { authoritative?: boolean }): DiscordApplyOutcome
  state(): DiscordConnectionState
  /** Cancels any pending retry and logs the client out. */
  stop(): Promise<void>
}

export function createDiscordConnection(options: DiscordConnectionOptions): DiscordConnection {
  const delays = options.retryDelaysMs?.length ? options.retryDelaysMs : DISCORD_LOGIN_RETRY_DELAYS_MS
  const schedule = options.schedule ?? ((fn, ms) => setTimeout(fn, ms))
  const cancel = options.cancel ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>))
  const { log } = options

  let state: DiscordConnectionState = 'idle'
  let activeToken: string | null = null
  let session: DiscordSession | null = null
  let retryHandle: unknown = null
  let failures = 0
  // Bumped whenever an attempt is superseded (new token, removal, stop), so a
  // login that settles late is discarded instead of taking over.
  let generation = 0
  let notConfiguredLogged = false
  // Which restart notice was last logged ('removed', or the pending token), so
  // a burst of config_changed notifications logs it once.
  let restartNotice: string | null = null

  const clearRetry = () => {
    if (retryHandle !== null) {
      cancel(retryHandle)
      retryHandle = null
    }
  }

  const attempt = (token: string) => {
    const gen = ++generation
    state = 'connecting'
    let pending: Promise<DiscordSession>
    try {
      pending = options.connect(token)
    } catch (err) {
      pending = Promise.reject(err)
    }
    pending.then(
      async (s) => {
        if (gen !== generation || state !== 'connecting') {
          await Promise.resolve(s.destroy()).catch(() => {})
          return
        }
        session = s
        state = 'connected'
        failures = 0
      },
      (err) => {
        if (gen !== generation || state !== 'connecting') return
        const delay = delays[Math.min(failures, delays.length - 1)]
        failures++
        log.error('Discord login failed — background jobs keep running; retrying', {
          module: MOD,
          retryInSeconds: Math.round(delay / 1000),
          error: err,
        })
        retryHandle = schedule(() => {
          retryHandle = null
          if (gen === generation && state === 'connecting') attempt(token)
        }, delay)
      },
    )
  }

  const start = (token: string) => {
    clearRetry()
    activeToken = token
    failures = 0
    notConfiguredLogged = false
    restartNotice = null
    attempt(token)
  }

  const logNotConfigured = () => {
    if (notConfiguredLogged) return
    notConfiguredLogged = true
    log.info(DISCORD_NOT_CONFIGURED_MESSAGE, { module: MOD })
  }

  return {
    apply(token, opts = {}) {
      const authoritative = opts.authoritative ?? true
      if (state === 'stopped') return 'unchanged'

      if (!token) {
        if (state === 'idle') {
          logNotConfigured()
          return 'not-configured'
        }
        if (!authoritative) return 'unchanged'
        if (state === 'connecting') {
          // Never logged in with the removed token; stop retrying it.
          clearRetry()
          generation++
          activeToken = null
          state = 'idle'
          logNotConfigured()
          return 'not-configured'
        }
        if (restartNotice !== 'removed') {
          restartNotice = 'removed'
          log.warn('Discord connection removed — the bot stays connected to Discord until the bot service restarts', { module: MOD })
        }
        return 'restart-required'
      }

      if (state === 'idle') {
        log.info('Discord token found — connecting to Discord', { module: MOD })
        start(token)
        return 'connecting'
      }
      if (token === activeToken) {
        restartNotice = null
        return 'unchanged'
      }
      if (!authoritative) return 'unchanged'
      if (state === 'connecting') {
        // Not logged in yet (for example a bad token being retried): switch to
        // the new one straight away.
        log.info('Discord token changed before login — connecting with the new token', { module: MOD })
        start(token)
        return 'connecting'
      }
      if (restartNotice !== token) {
        restartNotice = token
        log.warn('Discord token changed — restart the bot service to connect with the new token', { module: MOD })
      }
      return 'restart-required'
    },

    state: () => state,

    async stop() {
      state = 'stopped'
      generation++
      clearRetry()
      const s = session
      session = null
      activeToken = null
      if (s) await Promise.resolve(s.destroy()).catch(() => {})
    },
  }
}
