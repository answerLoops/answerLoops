import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// Boots the real bot/index.ts with its database, Discord and HTTP dependencies
// mocked. The bot process is the worker for knowledge-base syncs, draft
// retries, Slack polling, reminders and the other sweeps, and it used to exit
// when no Discord token was found, so a self-hosted install without Discord ran
// none of them (and the container restarted forever). These tests pin that the
// process now starts every background job either way, connects to Discord only
// when a token exists, and connects when a token is saved later.

const TOKEN = '<discord-token>'
const BOT_SECRET = '<bot-secret>'

const h = vi.hoisted(() => {
  type Handler = (...args: unknown[]) => unknown
  const state = {
    clients: [] as {
      opts: unknown
      handlers: Map<string, Handler[]>
      login: ReturnType<typeof vi.fn>
      destroy: ReturnType<typeof vi.fn>
    }[],
    loginImpl: (_token: string): Promise<string> => Promise.resolve('ok'),
    pgOptions: [] as { onnotify: (channel: string, payload: string) => void }[],
    pgUnsafe: [] as string[],
  }
  const nameProxy = () => new Proxy({}, { get: (_t, k) => String(k) })
  class FakeClient {
    opts: unknown
    handlers = new Map<string, Handler[]>()
    login = vi.fn((token: string) => state.loginImpl(token))
    destroy = vi.fn(async () => {})
    guilds = { cache: new Map() }
    constructor(opts: unknown) {
      this.opts = opts
      state.clients.push(this)
    }
    isReady() { return false }
    on(ev: string, fn: Handler) {
      this.handlers.set(ev, [...(this.handlers.get(ev) ?? []), fn])
      return this
    }
    once(ev: string, fn: Handler) { return this.on(ev, fn) }
  }
  return { state, nameProxy, FakeClient }
})

vi.mock('discord.js', () => ({
  Client: h.FakeClient,
  GatewayIntentBits: h.nameProxy(),
  Events: h.nameProxy(),
  Partials: h.nameProxy(),
  MessageFlags: h.nameProxy(),
}))

vi.mock('postgres', () => ({
  default: vi.fn((_url: string, options: { onnotify: (c: string, p: string) => void }) => {
    h.state.pgOptions.push(options)
    return {
      unsafe: vi.fn(async (q: string) => { h.state.pgUnsafe.push(q); return [] }),
      end: vi.fn(async () => {}),
    }
  }),
}))

vi.mock('../../bot/slash', () => ({
  registerSlashCommands: vi.fn(async () => {}),
  handleAsk: vi.fn(),
  handleSummarize: vi.fn(),
  SLASH_NOT_CONNECTED_MESSAGE: 'not connected',
}))

vi.mock('../../lib/logger', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

vi.mock('../../lib/db/schema', () => ({ DEFAULT_ORG_ID: 1 }))

vi.mock('../../lib/db/queries/integrations', () => ({
  getIntegration: vi.fn(async () => null),
  listActiveSlackIntegrations: vi.fn(async () => [{ org_id: 1 }]),
  parseChannelIds: vi.fn(() => ['111']),
  saveGuildChannelMap: vi.fn(async () => {}),
}))

vi.mock('../../lib/db/queries/discord-guilds', () => ({
  getDiscordGuildByGuildId: vi.fn(async () => null),
  parseDiscordGuildChannelIds: vi.fn(() => []),
}))

vi.mock('../../lib/db/queries/tickets', () => ({
  markDiscordDeleted: vi.fn(async () => {}),
  markThreadDiscordDeleted: vi.fn(async () => {}),
  failExhaustedAIDraftRetries: vi.fn(async () => []),
  getStuckPendingTickets: vi.fn(async () => []),
  STUCK_DRAFT_THRESHOLD_MINUTES: 5,
}))

vi.mock('../../lib/slack/poller', () => ({
  startSlackPoller: vi.fn(),
  reloadSlackPoller: vi.fn(),
  stopSlackPoller: vi.fn(),
}))

vi.mock('../../lib/db/queries/orgs', () => ({
  getOrgsPendingPurge: vi.fn(async () => []),
  hardPurgeOrg: vi.fn(async () => {}),
}))

vi.mock('../../lib/db/queries/unconfirmed-accounts', () => ({
  getUnconfirmedAccounts: vi.fn(async () => []),
  removeUnconfirmedAccount: vi.fn(async () => 'kept'),
}))

vi.mock('../../lib/ai/draft-failure', () => ({ notifyDraftFailed: vi.fn(async () => {}) }))

vi.mock('../../lib/db/queries/kb-sync-jobs', () => ({
  claimNextKbSyncJob: vi.fn(async () => null),
  reclaimStuckKbSyncJobs: vi.fn(async () => 0),
}))

vi.mock('../../lib/db/queries/kb-review', () => ({ purgeExpiredReviewText: vi.fn(async () => 0) }))
vi.mock('../../lib/db/queries/widget-answer-flags', () => ({ purgeExpiredFlagText: vi.fn(async () => 0) }))
vi.mock('../../lib/db/queries/kb-usage', () => ({ pruneArticleUsage: vi.fn(async () => 0) }))
vi.mock('../../lib/db/queries/kb-archive-retention', () => ({ retireUrlDedupeArchives: vi.fn(async () => false) }))
vi.mock('../../lib/db/queries/kb-answers', () => ({ pruneAnswerReferences: vi.fn(async () => 0) }))
vi.mock('../../lib/db/queries/kb-support', () => ({
  sweepSupportAssessments: vi.fn(async () => ({ excerptsCleared: 0, assessmentsDeleted: 0 })),
}))
vi.mock('../../lib/kb/sort-at-backfill', () => ({ runArticleSortAtBackfill: vi.fn(async () => 0) }))
vi.mock('../../lib/db/direct-url', () => ({ getDirectDatabaseUrl: vi.fn(() => 'postgres://bot-test') }))
vi.mock('../../lib/billing/plans', () => ({ getDeploymentMode: vi.fn(() => 'self-hosted') }))
vi.mock('../../lib/db/queries/feature-flags', () => ({ getOrgIdsWithFlag: vi.fn(async () => new Set()) }))

import { logger } from '../../lib/logger'
import { getIntegration } from '../../lib/db/queries/integrations'
import { startSlackPoller, reloadSlackPoller } from '../../lib/slack/poller'
import { getOrgsPendingPurge } from '../../lib/db/queries/orgs'
import { getUnconfirmedAccounts, removeUnconfirmedAccount } from '../../lib/db/queries/unconfirmed-accounts'
import { failExhaustedAIDraftRetries } from '../../lib/db/queries/tickets'
import { reclaimStuckKbSyncJobs } from '../../lib/db/queries/kb-sync-jobs'
import { purgeExpiredReviewText } from '../../lib/db/queries/kb-review'
import { runArticleSortAtBackfill } from '../../lib/kb/sort-at-backfill'
import { DISCORD_NOT_CONFIGURED_MESSAGE } from '../../bot/discord-connection'

const SWEEP_ROUTES = [
  '/api/kb/embedding-migration/run',
  '/api/kb/retitle-imports/run',
  '/api/kb/docs-reprocess/run',
  '/api/billing/trial-reminders/run',
  '/api/digest/run',
]

const discordRow = {
  bot_token: TOKEN,
  bot_secret: BOT_SECRET,
}

let fetchMock: ReturnType<typeof vi.fn>
let exitSpy: ReturnType<typeof vi.spyOn>
let signalListeners: { SIGINT: Set<unknown>; SIGTERM: Set<unknown> }

async function bootBot() {
  vi.resetModules()
  await import('../../bot/index')
}

beforeEach(() => {
  vi.useFakeTimers()
  h.state.clients.length = 0
  h.state.pgOptions.length = 0
  h.state.pgUnsafe.length = 0
  h.state.loginImpl = () => Promise.resolve('ok')
  vi.mocked(getIntegration).mockReset().mockResolvedValue(null)
  vi.stubEnv('DISCORD_TOKEN', '')
  vi.stubEnv('DISCORD_CHANNEL_IDS', '')
  vi.stubEnv('DISCORD_APPLICATION_ID', '')
  vi.stubEnv('BOT_SECRET', BOT_SECRET)
  vi.stubEnv('BOT_TARGET_URL', 'http://app:3000')
  // Every sweep route answers 200; the daily email schedule reads the body.
  fetchMock = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ ok: true, retryPending: false }) }))
  vi.stubGlobal('fetch', fetchMock)
  exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never)
  signalListeners = {
    SIGINT: new Set(process.listeners('SIGINT')),
    SIGTERM: new Set(process.listeners('SIGTERM')),
  }
})

afterEach(() => {
  for (const sig of ['SIGINT', 'SIGTERM'] as const) {
    for (const l of process.listeners(sig)) {
      if (!signalListeners[sig].has(l)) process.removeListener(sig, l)
    }
  }
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  exitSpy.mockRestore()
  vi.clearAllMocks()
})

async function expectBackgroundJobsStarted() {
  await vi.waitFor(() => {
    // LISTEN connection for config_changed and kb_sync_job_queued
    expect(h.state.pgUnsafe).toContain('LISTEN config_changed; LISTEN kb_sync_job_queued')
    expect(startSlackPoller).toHaveBeenCalledWith([1])
    expect(reclaimStuckKbSyncJobs).toHaveBeenCalled() // KB sync worker
    expect(getOrgsPendingPurge).toHaveBeenCalled() // org purge
    expect(getUnconfirmedAccounts).toHaveBeenCalled() // unconfirmed accounts
    expect(purgeExpiredReviewText).toHaveBeenCalled() // KB retention
    expect(runArticleSortAtBackfill).toHaveBeenCalledTimes(1) // sort_at backfill, once
    expect(failExhaustedAIDraftRetries).toHaveBeenCalled() // stuck tickets + draft retry reaper
    const urls = fetchMock.mock.calls.map(([u]) => String(u))
    for (const route of SWEEP_ROUTES) expect(urls).toContain(`http://app:3000${route}`)
  })
}

describe('bot/index.ts without a Discord token', () => {
  it('does not exit, does not create a Discord client, and starts every background job', async () => {
    await bootBot()
    await expectBackgroundJobsStarted()

    expect(exitSpy).not.toHaveBeenCalled()
    expect(h.state.clients).toHaveLength(0)
    const infos = vi.mocked(logger.info).mock.calls.filter(([m]) => m === DISCORD_NOT_CONFIGURED_MESSAGE)
    expect(infos).toHaveLength(1)
    expect(vi.mocked(logger.error)).not.toHaveBeenCalled()
  })

  it('handles config_changed without a client, and stays off Discord while no token is saved', async () => {
    await bootBot()
    await expectBackgroundJobsStarted()
    h.state.pgOptions[0].onnotify('config_changed', '')
    await vi.waitFor(() => expect(reloadSlackPoller).toHaveBeenCalled())
    expect(h.state.clients).toHaveLength(0)
    expect(exitSpy).not.toHaveBeenCalled()
    // Logged once at startup, not again on every reload.
    const infos = vi.mocked(logger.info).mock.calls.filter(([m]) => m === DISCORD_NOT_CONFIGURED_MESSAGE)
    expect(infos).toHaveLength(1)
  })

  it('connects to Discord when a token is saved later (config_changed)', async () => {
    await bootBot()
    await expectBackgroundJobsStarted()
    expect(h.state.clients).toHaveLength(0)

    vi.mocked(getIntegration).mockResolvedValue(discordRow as never)
    h.state.pgOptions[0].onnotify('config_changed', '')

    await vi.waitFor(() => expect(h.state.clients).toHaveLength(1))
    expect(h.state.clients[0].login).toHaveBeenCalledWith(TOKEN)
    expect(h.state.clients[0].handlers.has('MessageCreate')).toBe(true)

    // A later notification with the same token does not open a second client.
    h.state.pgOptions[0].onnotify('config_changed', '')
    await vi.waitFor(() => expect(reloadSlackPoller).toHaveBeenCalledTimes(2))
    expect(h.state.clients).toHaveLength(1)
    expect(exitSpy).not.toHaveBeenCalled()
  })
})

describe('bot/index.ts when the database read fails at startup', () => {
  it('keeps running and reads the config again, connecting once the saved token is readable', async () => {
    vi.mocked(getIntegration).mockRejectedValueOnce(new Error('database unreachable'))
    await bootBot()
    await expectBackgroundJobsStarted()
    expect(h.state.clients).toHaveLength(0)
    expect(exitSpy).not.toHaveBeenCalled()

    vi.mocked(getIntegration).mockResolvedValue(discordRow as never)
    await vi.advanceTimersByTimeAsync(60_000)
    await vi.waitFor(() => expect(h.state.clients).toHaveLength(1))
    expect(h.state.clients[0].login).toHaveBeenCalledWith(TOKEN)
  })
})

describe('bot/index.ts with a Discord token', () => {
  it('logs in with the saved token and starts every background job', async () => {
    vi.mocked(getIntegration).mockResolvedValue(discordRow as never)
    await bootBot()
    await expectBackgroundJobsStarted()
    await vi.waitFor(() => expect(h.state.clients).toHaveLength(1))
    expect(h.state.clients[0].login).toHaveBeenCalledWith(TOKEN)
    expect(h.state.clients[0].handlers.has('ClientReady')).toBe(true)
    expect(exitSpy).not.toHaveBeenCalled()
    const infos = vi.mocked(logger.info).mock.calls.filter(([m]) => m === DISCORD_NOT_CONFIGURED_MESSAGE)
    expect(infos).toHaveLength(0)
  })

  it('logs in with DISCORD_TOKEN from the environment when nothing is saved', async () => {
    vi.stubEnv('DISCORD_TOKEN', TOKEN)
    await bootBot()
    await vi.waitFor(() => expect(h.state.clients).toHaveLength(1))
    expect(h.state.clients[0].login).toHaveBeenCalledWith(TOKEN)
  })

  it('a failed login is logged and retried while the background jobs keep running', async () => {
    h.state.loginImpl = () => Promise.reject(new Error('An invalid token was provided.'))
    vi.mocked(getIntegration).mockResolvedValue(discordRow as never)
    await bootBot()
    await expectBackgroundJobsStarted()
    await vi.waitFor(() =>
      expect(vi.mocked(logger.error)).toHaveBeenCalledWith(
        'Discord login failed — background jobs keep running; retrying',
        expect.any(Object),
      ),
    )
    expect(h.state.clients[0].destroy).toHaveBeenCalled()
    expect(exitSpy).not.toHaveBeenCalled()
  })
})

describe('bot/index.ts article sort_at backfill', () => {
  it('runs again a minute after a failed pass, and stops once a pass succeeds', async () => {
    vi.mocked(runArticleSortAtBackfill).mockRejectedValueOnce(new Error('database unreachable'))
    await bootBot()
    await vi.waitFor(() => expect(runArticleSortAtBackfill).toHaveBeenCalledTimes(1))
    await vi.waitFor(() =>
      expect(vi.mocked(logger.error)).toHaveBeenCalledWith('kb sort_at backfill failed; retrying', expect.any(Object)),
    )

    await vi.advanceTimersByTimeAsync(59_000)
    expect(runArticleSortAtBackfill).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(2_000)
    await vi.waitFor(() => expect(runArticleSortAtBackfill).toHaveBeenCalledTimes(2))

    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(runArticleSortAtBackfill).toHaveBeenCalledTimes(2)
    expect(exitSpy).not.toHaveBeenCalled()
  })
})

describe('bot/index.ts unconfirmed account sweep', () => {
  it('removes each listed account, and one failure does not stop the rest', async () => {
    vi.mocked(getUnconfirmedAccounts).mockResolvedValueOnce([1, 2, 3])
    vi.mocked(removeUnconfirmedAccount)
      .mockResolvedValueOnce('removed')
      .mockRejectedValueOnce(new Error('lock timeout'))
      .mockResolvedValueOnce('removed')
    await bootBot()
    await expectBackgroundJobsStarted()

    await vi.waitFor(() => expect(removeUnconfirmedAccount).toHaveBeenCalledTimes(3))
    expect(vi.mocked(removeUnconfirmedAccount).mock.calls.map(([id]) => id)).toEqual([1, 2, 3])
    await vi.waitFor(() =>
      expect(vi.mocked(logger.info)).toHaveBeenCalledWith('unconfirmed account removed', expect.objectContaining({ userId: 3 })),
    )
    expect(vi.mocked(logger.info)).toHaveBeenCalledWith('unconfirmed account removed', expect.objectContaining({ userId: 1 }))
    expect(vi.mocked(logger.info)).not.toHaveBeenCalledWith('unconfirmed account removed', expect.objectContaining({ userId: 2 }))
    expect(vi.mocked(logger.error)).toHaveBeenCalledWith(
      'unconfirmed account sweep: failed to remove account',
      expect.objectContaining({ userId: 2 }),
    )
    expect(exitSpy).not.toHaveBeenCalled()
  })

  it('logs and removes nothing when the list cannot be read', async () => {
    vi.mocked(getUnconfirmedAccounts).mockRejectedValueOnce(new Error('database unreachable'))
    await bootBot()
    await expectBackgroundJobsStarted()

    await vi.waitFor(() =>
      expect(vi.mocked(logger.error)).toHaveBeenCalledWith('unconfirmed account sweep: failed to list accounts', expect.any(Object)),
    )
    expect(removeUnconfirmedAccount).not.toHaveBeenCalled()
    expect(exitSpy).not.toHaveBeenCalled()
  })
})
