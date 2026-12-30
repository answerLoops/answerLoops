import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Runs both save actions, with Slack and the database faked at the edges. The
// order matters: joining many channels can outlast the request, so the
// selection has to be stored before the first join.

const h = vi.hoisted(() => ({ events: [] as string[], saved: [] as Record<string, unknown>[] }))

vi.mock('next/cache', () => ({ refresh: vi.fn(), revalidatePath: vi.fn() }))
vi.mock('@/lib/auth/org', () => ({ requireOrgAccess: async () => ({ ok: true, orgId: 7 }) }))
vi.mock('@/lib/billing/entitlements-server', () => ({ orgHasFeature: async () => true }))
vi.mock('@/lib/db/queries/integrations', async (original) => ({
  ...(await original<typeof import('@/lib/db/queries/integrations')>()),
  getIntegration: async () => ({ bot_token: 'xoxb-saved', bot_secret: 'secret' }),
  upsertIntegration: async (row: Record<string, unknown>) => {
    await Promise.resolve()
    h.events.push('saved')
    h.saved.push(row)
  },
}))

import { saveSlackChannelsAction, saveSlackIntegrationAction } from '@/lib/actions/integrations'

function form(fields: Record<string, string>) {
  const fd = new FormData()
  for (const [key, value] of Object.entries(fields)) fd.set(key, value)
  return fd
}

const actions = [
  ['saveSlackChannelsAction', 'xoxb-saved', (channelIds: string) => saveSlackChannelsAction(null, form({ channelIds }))],
  ['saveSlackIntegrationAction', 'xoxb-typed', (channelIds: string) =>
    saveSlackIntegrationAction(null, form({ botToken: 'xoxb-typed', teamId: 'T12345678', channelIds }))],
] as const

describe.each(actions)('%s', (_name, token, save) => {
  beforeEach(() => {
    h.events.length = 0
    h.saved.length = 0
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      const method = String(url).split('/').at(-1)
      if (method === 'auth.test') return Response.json({ ok: true, team_id: 'T12345678' })
      const channel = new URLSearchParams(String(init.body)).get('channel')
      const bearer = (init.headers as Record<string, string>).Authorization
      h.events.push(`${method} ${channel} ${bearer}`)
      return Response.json(channel === 'C2' ? { ok: false, error: 'channel_not_found' } : { ok: true })
    }))
  })
  afterEach(() => vi.unstubAllGlobals())

  it('stores the selection before the first join', async () => {
    await save('C1, C3')
    expect(h.events).toEqual(['saved', `conversations.join C1 Bearer ${token}`, `conversations.join C3 Bearer ${token}`])
    expect(h.saved[0]).toMatchObject({ orgId: 7, platform: 'slack', channelIds: ['C1', 'C3'] })
  })

  it('returns the warning, and keeps the channel that needs an invite in the selection', async () => {
    const result = await save('C1,C2,C3')
    expect(result?.error).toBeUndefined()
    expect(result?.warning).toMatch(/^The bot is in 2 of 3 selected channels\..*invite the bot.*: C2\.$/)
    expect(h.saved[0].channelIds).toEqual(['C1', 'C2', 'C3'])
  })

  it('returns nothing to show when every channel is joined', async () => {
    expect(await save('C1')).toBeNull()
  })
})
