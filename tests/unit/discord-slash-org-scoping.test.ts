import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

// Discord /ask and /summarize must run for the org that owns the server the
// command was used in. The bot picks the config from the server; the app
// checks that the credential and the server belong to the same org.

const h = vi.hoisted(() => ({
  integrationBySecret: new Map<string, { org_id: number }>(),
  guildOwner: new Map<string, number>(),
  reserveGeneration: vi.fn(async () => ({ granted: true, generationId: 'gen-1' })),
  commitDeflection: vi.fn(async () => {}),
  generate: vi.fn(async () => ({ text: 'An answer' })),
}))

vi.mock('@/lib/db/queries/integrations', () => ({
  getIntegrationByBotSecret: vi.fn(async (secret: string) => h.integrationBySecret.get(secret) ?? null),
}))
vi.mock('@/lib/db/queries/discord-guilds', () => ({
  getDiscordGuildOrgId: vi.fn(async (guildId: string) => h.guildOwner.get(guildId) ?? null),
}))
vi.mock('@/lib/billing/usage', () => ({ reserveGeneration: h.reserveGeneration, commitDeflection: h.commitDeflection }))
vi.mock('@/lib/billing/entitlements-server', () => ({ orgRateLimitPerMinute: vi.fn(async () => 50) }))
vi.mock('@/lib/ratelimit', () => ({ rateLimitShared: vi.fn(async () => ({ ok: true })) }))
vi.mock('@/lib/ai/models', () => ({
  chatModel: vi.fn(async () => ({})),
  DEFAULT_CHAT_MODEL: 'default',
  NoAIProviderConfiguredError: class NoAIProviderConfiguredError extends Error {},
}))
vi.mock('@/lib/ai/errors', () => ({ aiUnavailableMessage: vi.fn(() => 'unavailable') }))
vi.mock('@/lib/ai/embed', () => ({ embedText: vi.fn(async () => [0]) }))
vi.mock('@/lib/db/queries/kb', () => ({ searchArticles: vi.fn(async () => []) }))
vi.mock('@/lib/kb/usage', () => ({
  countArticleUsage: vi.fn(async () => {}), newAnswerId: vi.fn(() => 'answer-1'), recordAnswerSources: vi.fn(async () => {}),
}))
vi.mock('@/lib/kb/support/runner', () => ({ scheduleSourceSupport: vi.fn() }))
vi.mock('@mastra/core/agent', () => ({
  Agent: class { generate = h.generate },
}))

import { orgForBotCredential, guildBelongsToOrg } from '@/app/api/slash/slash-auth'
import { POST as askPOST } from '@/app/api/slash/ask/route'
import { POST as summarizePOST } from '@/app/api/slash/summarize/route'
import { resolveSlashConfig, type BotConfig } from '../../bot/handlers'
import { slashFailureMessage, SLASH_NOT_CONNECTED_MESSAGE } from '../../bot/slash'

const PLATFORM = '<platform-bot-secret>'
const ORG_A = '<org-a-bot-secret>'
const ORG_B = '<org-b-bot-secret>'
const GUILD_A = '200000000000000001'
const GUILD_B = '200000000000000002'
const GUILD_UNCONNECTED = '200000000000000003'

function req(url: string, secret: string | null, body: unknown) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (secret) headers.Authorization = `Bearer ${secret}`
  return new Request(url, { method: 'POST', headers, body: JSON.stringify(body) })
}
const ask = (secret: string | null, guildId: string) =>
  askPOST(req('http://app.test/api/slash/ask', secret, { question: 'How do I reset it?', channel_id: 'c1', guild_id: guildId }))
const summarize = (secret: string | null, guildId: string) =>
  summarizePOST(req('http://app.test/api/slash/summarize', secret, { messages: ['a: hello there'], channel_id: 'c1', guild_id: guildId }))

let prevSecret: string | undefined
beforeEach(() => {
  vi.clearAllMocks()
  prevSecret = process.env.BOT_SECRET
  process.env.BOT_SECRET = PLATFORM
  h.integrationBySecret.clear()
  h.integrationBySecret.set(ORG_A, { org_id: 10 })
  h.integrationBySecret.set(ORG_B, { org_id: 20 })
  h.guildOwner.clear()
  h.guildOwner.set(GUILD_A, 10)
  h.guildOwner.set(GUILD_B, 20)
})
afterEach(() => {
  if (prevSecret === undefined) delete process.env.BOT_SECRET
  else process.env.BOT_SECRET = prevSecret
})

describe('orgForBotCredential', () => {
  it('maps an org secret to its org and the platform secret to the default org', async () => {
    expect(await orgForBotCredential(req('http://x', ORG_A, {}))).toBe(10)
    expect(await orgForBotCredential(req('http://x', PLATFORM, {}))).toBe(1)
  })

  it('returns null for a missing or unknown credential', async () => {
    expect(await orgForBotCredential(req('http://x', null, {}))).toBeNull()
    expect(await orgForBotCredential(req('http://x', '<unknown-secret>', {}))).toBeNull()
  })
})

describe('guildBelongsToOrg', () => {
  it('accepts only the org the server is connected to', async () => {
    expect(await guildBelongsToOrg(GUILD_A, 10)).toBe(true)
    expect(await guildBelongsToOrg(GUILD_A, 20)).toBe(false)
    expect(await guildBelongsToOrg(GUILD_A, 1)).toBe(false)
  })

  it('lets only the default org serve a server with no connection row', async () => {
    expect(await guildBelongsToOrg(GUILD_UNCONNECTED, 1)).toBe(true)
    expect(await guildBelongsToOrg(GUILD_UNCONNECTED, 10)).toBe(false)
  })
})

describe.each([
  ['/api/slash/ask', ask],
  ['/api/slash/summarize', summarize],
] as const)('%s', (_name, call) => {
  it('runs for the org that owns the server', async () => {
    const res = await call(ORG_A, GUILD_A)
    expect(res.status).toBe(200)
    expect(h.reserveGeneration).toHaveBeenCalledWith(10)
  })

  it('refuses the platform secret for a server connected to another org, before any spend', async () => {
    const res = await call(PLATFORM, GUILD_A)
    expect(res.status).toBe(403)
    expect(h.reserveGeneration).not.toHaveBeenCalled()
    expect(h.generate).not.toHaveBeenCalled()
  })

  it('refuses one org’s secret for another org’s server', async () => {
    const res = await call(ORG_A, GUILD_B)
    expect(res.status).toBe(403)
    expect(h.reserveGeneration).not.toHaveBeenCalled()
  })

  it('lets the default org serve a server with no connection row', async () => {
    const res = await call(PLATFORM, GUILD_UNCONNECTED)
    expect(res.status).toBe(200)
    expect(h.reserveGeneration).toHaveBeenCalledWith(1)
  })

  it('returns 401 without a valid credential', async () => {
    expect((await call(null, GUILD_A)).status).toBe(401)
    expect((await call('<unknown-secret>', GUILD_A)).status).toBe(401)
  })

  it('returns 400 when guild_id is missing or not a Discord id', async () => {
    expect((await call(ORG_A, '')).status).toBe(400)
    expect((await call(ORG_A, 'not-a-snowflake')).status).toBe(400)
  })
})

describe('resolveSlashConfig (bot)', () => {
  const fallback: BotConfig = { targetUrl: 'http://app', botSecret: PLATFORM, channelIds: ['monitored'] }
  const orgCfg = { orgId: 10, config: { targetUrl: 'http://app', botSecret: ORG_A, channelIds: ['x'] } }

  it('refuses outside a server (DMs)', () => {
    expect(resolveSlashConfig({ guildId: null, channelId: 'monitored', parentChannelId: null, orgCfg: null, fallback })).toBeNull()
  })

  it('uses the owning org’s config for a connected server', () => {
    expect(resolveSlashConfig({ guildId: GUILD_A, channelId: 'anything', parentChannelId: null, orgCfg, fallback }))
      .toEqual({ targetUrl: 'http://app', botSecret: ORG_A })
  })

  it('refuses a connected server whose org has no credential', () => {
    const noSecret = { orgId: 10, config: { ...orgCfg.config, botSecret: '' } }
    expect(resolveSlashConfig({ guildId: GUILD_A, channelId: 'monitored', parentChannelId: null, orgCfg: noSecret, fallback })).toBeNull()
  })

  it('uses the default config for an unconnected server only in a monitored channel or its threads', () => {
    expect(resolveSlashConfig({ guildId: GUILD_UNCONNECTED, channelId: 'monitored', parentChannelId: null, orgCfg: null, fallback }))
      .toEqual({ targetUrl: 'http://app', botSecret: PLATFORM })
    expect(resolveSlashConfig({ guildId: GUILD_UNCONNECTED, channelId: 'thread-1', parentChannelId: 'monitored', orgCfg: null, fallback }))
      .toEqual({ targetUrl: 'http://app', botSecret: PLATFORM })
    expect(resolveSlashConfig({ guildId: GUILD_UNCONNECTED, channelId: 'other', parentChannelId: null, orgCfg: null, fallback })).toBeNull()
  })
})

describe('slash command wiring', () => {
  const read = (p: string) => fs.readFileSync(path.join(process.cwd(), p), 'utf-8')

  it('tells the member the server is not connected on a 403', () => {
    expect(slashFailureMessage(403, 'fallback')).toBe(SLASH_NOT_CONNECTED_MESSAGE)
    expect(slashFailureMessage(500, 'fallback')).toBe('fallback')
  })

  it('registers both commands for servers only', () => {
    expect(read('bot/slash.ts').match(/\.setContexts\(InteractionContextType\.Guild\)/g)).toHaveLength(2)
  })

  it('sends the server id with both commands', () => {
    expect(read('bot/slash.ts').match(/guild_id: interaction\.guildId/g)).toHaveLength(2)
  })

  it('no longer runs every command with one fixed config', () => {
    const src = read('bot/index.ts')
    expect(src).not.toContain('live.slashConfig')
    expect(src).toContain('resolveSlashConfig(')
  })

  it('lets the bot reach the slash endpoints without a browser session', () => {
    const publicPaths = read('auth.ts').match(/const PUBLIC_PATHS = \[([^\]]*)\]/)?.[1] ?? ''
    expect(publicPaths).toContain("'/api/slash'")
  })
})
