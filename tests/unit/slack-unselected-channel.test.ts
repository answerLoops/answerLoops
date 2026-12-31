import { createHmac } from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { logger } from '@/lib/logger'

// Slack sends the webhook every message from every channel the bot is in, and
// the bot stays in a channel after an admin deselects it. Only the channels
// saved in Integrations → Slack open tickets, so none do until a list is saved.
// A reply on an open ticket is kept.

const SECRET = 'signing-secret'
const { processCommunityMessage, getTicketByThreadId, integration } = vi.hoisted(() => ({
  processCommunityMessage: vi.fn(async () => ({ ticket_id: 1 })),
  getTicketByThreadId: vi.fn(async (): Promise<{ id: number } | null> => null),
  integration: { org_id: 7, webhook_secret: 'signing-secret', bot_token: null, channel_ids: null as string | null },
}))

vi.mock('@/lib/ingest/pipeline', () => ({ processCommunityMessage }))
vi.mock('@/lib/ingest/limits', async (original) => ({
  ...(await original<typeof import('@/lib/ingest/limits')>()),
  isIngestRateLimited: async () => false,
}))
vi.mock('@/lib/db/queries/tickets', async (original) => ({
  ...(await original<typeof import('@/lib/db/queries/tickets')>()),
  getTicketByThreadId,
}))
vi.mock('@/lib/db/queries/integrations', async (original) => ({
  ...(await original<typeof import('@/lib/db/queries/integrations')>()),
  getIntegrationByTeamId: async () => integration,
}))

async function post(channel: string, message: { text?: string; thread_ts?: string } = {}) {
  const { POST } = await import('@/app/api/slack/events/route')
  const body = JSON.stringify({
    type: 'event_callback',
    team_id: 'T1',
    event: { type: 'message', channel, user: 'U1', ts: '1767000000.000100', text: 'How do I rotate my API key?', ...message },
  })
  const timestamp = String(Math.floor(Date.now() / 1000))
  const signature = `v0=${createHmac('sha256', SECRET).update(`v0:${timestamp}:${body}`).digest('hex')}`
  return POST(new Request('http://localhost/api/slack/events', {
    method: 'POST',
    body,
    headers: { 'x-slack-request-timestamp': timestamp, 'x-slack-signature': signature },
  }))
}

describe('Slack webhook and the saved channel list', () => {
  const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})

  beforeEach(() => {
    warn.mockClear()
    processCommunityMessage.mockClear()
    getTicketByThreadId.mockResolvedValue(null)
  })

  it('creates a ticket from a selected channel', async () => {
    integration.channel_ids = JSON.stringify(['C_SELECTED'])
    expect((await post('C_SELECTED')).status).toBe(200)
    expect(processCommunityMessage).toHaveBeenCalledOnce()
  })

  it('ignores a channel the bot is in but nobody selected', async () => {
    integration.channel_ids = JSON.stringify(['C_SELECTED'])
    const res = await post('C_DESELECTED')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true })
    expect(processCommunityMessage).not.toHaveBeenCalled()
  })

  it('keeps a reply on an open ticket after its channel is deselected', async () => {
    integration.channel_ids = JSON.stringify(['C_SELECTED'])
    getTicketByThreadId.mockResolvedValue({ id: 1 })
    await post('C_DESELECTED', { text: 'still broken', thread_ts: '1766000000.000100' })
    expect(processCommunityMessage).toHaveBeenCalledOnce()
  })

  it('ignores a thread in a deselected channel that has no ticket', async () => {
    integration.channel_ids = JSON.stringify(['C_SELECTED'])
    expect((await post('C_DESELECTED', { thread_ts: '1766000000.000100' })).status).toBe(200)
    expect(processCommunityMessage).not.toHaveBeenCalled()
  })

  it.each([['never saved', null], ['empty', '[]']])('opens no ticket when the list is %s', async (_name, saved) => {
    integration.channel_ids = saved
    const res = await post('C_ANY')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true })
    expect(processCommunityMessage).not.toHaveBeenCalled()
    expect(warn).not.toHaveBeenCalled()
  })

  it('opens no ticket and logs a warning when the saved list cannot be read', async () => {
    integration.channel_ids = '["C_SELECTED"'
    expect((await post('C_SELECTED')).status).toBe(200)
    expect(processCommunityMessage).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledOnce()
  })

  it('keeps a reply on an open ticket when no list is saved', async () => {
    integration.channel_ids = null
    getTicketByThreadId.mockResolvedValue({ id: 1 })
    expect((await post('C_ANY', { text: 'still broken', thread_ts: '1766000000.000100' })).status).toBe(200)
    expect(processCommunityMessage).toHaveBeenCalledOnce()
  })
})
