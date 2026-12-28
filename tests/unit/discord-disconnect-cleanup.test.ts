import { describe, it, expect, vi, beforeEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

// Disconnecting Discord must remove an org's connected servers together with
// its integration row, and the bot must only ever forward a server's traffic
// with the credential of the org that server belongs to.

const h = vi.hoisted(() => ({
  requireOrgAccess: vi.fn(),
  deleteDiscordConnection: vi.fn(async () => {}),
  deleteIntegration: vi.fn(async () => {}),
  txDeletes: [] as string[],
}))

vi.mock('@/lib/auth/org', () => ({ requireOrgAccess: h.requireOrgAccess }))
vi.mock('next/cache', () => ({ refresh: vi.fn() }))
vi.mock('@/lib/db/queries/integrations', () => ({
  getIntegration: vi.fn(async () => null),
  upsertIntegration: vi.fn(),
  getIntegrationByBotSecret: vi.fn(async () => null),
  deleteIntegration: h.deleteIntegration,
  issueGoogleChatPairingCode: vi.fn(),
}))
vi.mock('@/lib/db/queries/discord-guilds', () => ({
  updateDiscordGuildChannels: vi.fn(),
  removeDiscordGuild: vi.fn(),
  deleteDiscordConnection: h.deleteDiscordConnection,
}))
vi.mock('@/lib/db/queries/email-domains', () => ({
  listEmailDomains: vi.fn(async () => []), getEmailDomainById: vi.fn(async () => null), getEmailDomainByDomain: vi.fn(async () => null), insertEmailDomain: vi.fn(), updateEmailDomainStatus: vi.fn(), deleteEmailDomain: vi.fn(), deleteAllEmailDomains: vi.fn(), MAX_EMAIL_DOMAINS_PER_ORG: 5,
}))
vi.mock('@/lib/email/domain', () => ({ registerDomain: vi.fn(), checkDomainStatus: vi.fn(), removeDomain: vi.fn() }))
vi.mock('@/lib/db/queries/email-oauth', () => ({ getEmailOauthConnection: vi.fn(async () => null), deleteEmailOauthConnection: vi.fn() }))
vi.mock('@/lib/email/gmail', () => ({ revokeGmailToken: vi.fn() }))
vi.mock('@/lib/email/outlook', () => ({ revokeOutlookToken: vi.fn() }))
vi.mock('@/lib/telegram/webhook', () => ({ registerTelegramWebhook: vi.fn() }))
vi.mock('@/lib/http/safe-url', () => ({
  UnsafeUrlError: class UnsafeUrlError extends Error {},
  assertPublicHttpsUrl: vi.fn(async (raw: string) => new URL(raw)),
}))

import { deleteDiscordIntegrationAction } from '@/lib/actions/integrations'
import { resolveGuildBotSecret, forwardMessage, forwardReaction, type BotConfig } from '../../bot/handlers'

beforeEach(() => {
  vi.clearAllMocks()
  h.txDeletes.length = 0
})

describe('deleteDiscordIntegrationAction', () => {
  it('removes the org’s connected servers and integration together', async () => {
    h.requireOrgAccess.mockResolvedValue({ ok: true, orgId: 42 })

    const result = await deleteDiscordIntegrationAction(null, new FormData())

    expect(result).toBeNull()
    expect(h.requireOrgAccess).toHaveBeenCalledWith(['owner', 'admin'])
    expect(h.deleteDiscordConnection).toHaveBeenCalledWith(42)
    // The integration row alone must never be deleted on its own path.
    expect(h.deleteIntegration).not.toHaveBeenCalled()
  })

  it('deletes nothing when the caller is not an owner or admin', async () => {
    h.requireOrgAccess.mockResolvedValue({ ok: false, error: 'Forbidden' })

    const result = await deleteDiscordIntegrationAction(null, new FormData())

    expect(result).toEqual({ error: 'Forbidden' })
    expect(h.deleteDiscordConnection).not.toHaveBeenCalled()
  })
})

describe('deleteDiscordConnection', () => {
  it('deletes discord_guilds and the discord integration row inside one transaction', async () => {
    vi.resetModules()
    vi.doUnmock('@/lib/db/queries/discord-guilds')
    const schema = await import('@/lib/db/schema')
    const tableName = (t: unknown) =>
      t === schema.discordGuilds ? 'discord_guilds' : t === schema.integrations ? 'integrations' : 'other'
    const outsideDelete = vi.fn()
    vi.doMock('@/lib/db/drizzle', () => ({
      getDb: () => ({
        delete: outsideDelete,
        transaction: async (fn: (tx: unknown) => Promise<void>) => {
          const tx = {
            delete: (t: unknown) => ({
              where: async () => { h.txDeletes.push(tableName(t)) },
            }),
          }
          await fn(tx)
        },
      }),
    }))

    const { deleteDiscordConnection } = await import('@/lib/db/queries/discord-guilds')
    await deleteDiscordConnection(42)

    expect(h.txDeletes).toEqual(['discord_guilds', 'integrations'])
    expect(outsideDelete).not.toHaveBeenCalled()
    vi.doUnmock('@/lib/db/drizzle')
  })
})

describe('resolveGuildBotSecret', () => {
  const DEFAULT = 1

  it('uses the org’s own secret when it has one', () => {
    expect(resolveGuildBotSecret({ guildOrgId: 7, orgBotSecret: '<org-secret>', envBotSecret: '<env-secret>', defaultOrgId: DEFAULT }))
      .toBe('<org-secret>')
  })

  it('never falls back to the platform secret for a server owned by another org', () => {
    expect(resolveGuildBotSecret({ guildOrgId: 7, orgBotSecret: null, envBotSecret: '<env-secret>', defaultOrgId: DEFAULT }))
      .toBeNull()
    expect(resolveGuildBotSecret({ guildOrgId: 7, orgBotSecret: '', envBotSecret: '<env-secret>', defaultOrgId: DEFAULT }))
      .toBeNull()
  })

  it('allows the platform secret only for the default org’s own servers', () => {
    expect(resolveGuildBotSecret({ guildOrgId: DEFAULT, orgBotSecret: null, envBotSecret: '<env-secret>', defaultOrgId: DEFAULT }))
      .toBe('<env-secret>')
  })

  it('returns null when nothing is configured at all', () => {
    expect(resolveGuildBotSecret({ guildOrgId: DEFAULT, orgBotSecret: undefined, envBotSecret: undefined, defaultOrgId: DEFAULT }))
      .toBeNull()
  })
})

describe('forwarding with no credential', () => {
  const cfg: BotConfig = { targetUrl: 'http://app.test', botSecret: '', channelIds: ['c1'] }

  it('forwardMessage sends nothing when the config has no secret', async () => {
    const fetchImpl = vi.fn()
    const result = await forwardMessage(
      {
        id: 'm1', content: 'How do I reset my password?', channelId: 'c1', guildId: 'g1',
        author: { bot: false, id: 'u1', username: 'member' },
        channel: { isThread: () => false, parentId: null },
      },
      cfg,
      fetchImpl,
    )
    expect(result).toEqual({ forwarded: false })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('forwardReaction sends nothing when the config has no secret', async () => {
    const fetchImpl = vi.fn()
    const result = await forwardReaction(
      { partial: false, emoji: { name: '👍' }, message: { id: 'm1' }, fetch: vi.fn() } as never,
      { bot: false, id: 'u1' } as never,
      cfg,
      fetchImpl,
    )
    expect(result).toEqual({ forwarded: false })
    expect(fetchImpl).not.toHaveBeenCalled()
  })
})

describe('bot/index.ts per-server credential', () => {
  const src = fs.readFileSync(path.join(process.cwd(), 'bot/index.ts'), 'utf-8')
  const start = src.indexOf('async function loadOrgConfigForGuild(')
  const body = src.slice(start, src.indexOf('\nasync function loadConfig(', start))

  it('resolves the credential through resolveGuildBotSecret, not a direct BOT_SECRET fallback', () => {
    expect(body).toContain('resolveGuildBotSecret(')
    expect(body).not.toMatch(/bot_secret\s*\?\?\s*process\.env\.BOT_SECRET/)
  })

  it('resolves a server with no credential to its own org with nothing monitored, not to null', () => {
    expect(body).toMatch(/channelIds:\s*botSecret === null \? \[\]/)
  })
})

describe('0095 cleanup migration', () => {
  const sqlText = fs.readFileSync(path.join(process.cwd(), 'drizzle/0095_discord_disconnect_cleanup.sql'), 'utf-8')
  const statement = sqlText.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n')

  it('only deletes server rows whose org has no discord integration row', () => {
    expect(statement).toMatch(/DELETE FROM discord_guilds/)
    expect(statement).toMatch(/NOT EXISTS\s*\(\s*SELECT 1 FROM integrations i\s+WHERE i\.org_id = g\.org_id AND i\.platform = 'discord'/)
  })

  it('keeps the default org’s rows (env-configured single-org installs)', () => {
    expect(statement).toMatch(/g\.org_id <> 1/)
  })
})
