import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { fetchMock } = vi.hoisted(() => ({
  fetchMock: vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(),
}))
vi.mock('@/lib/mock-mode', () => ({ MOCK_EXTERNALS: false }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('@/lib/db/queries/integrations', () => ({ getIntegration: vi.fn(async () => ({ bot_token: 'token' })) }))
vi.mock('@/lib/google-chat/auth', () => ({ getGoogleChatAccessToken: vi.fn(async () => 'token') }))

import { sendToSlackChannel } from '@/lib/slack/send'
import { sendToGoogleChatSpace } from '@/lib/google-chat/send'

const sentText = () => JSON.parse(String(fetchMock.mock.calls[0][1]?.body)).text as string

beforeEach(() => {
  fetchMock.mockReset()
  fetchMock.mockImplementation(async () => new Response(JSON.stringify({ ok: true, ts: '17.1', name: 'spaces/1/messages/2' })))
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => {
  vi.unstubAllGlobals()
})

describe('Slack outbound text', () => {
  it.each([
    ['<!channel>', '@channel'],
    ['<!here>', '@here'],
    ['<!everyone>', '@everyone'],
    ['<!group>', '@group'],
    ['<!channel|channel>', '@channel'],
  ])('sends %s as plain words', async (token, words) => {
    await sendToSlackChannel('C1', `Hi ${token}, see below`, 3)

    expect(sentText()).toBe(`Hi ${words}, see below`)
  })

  it('keeps user group, user and link formatting', async () => {
    const text = 'Escalating <!subteam^S012> and <@U012>: <https://example.com|docs>'

    await sendToSlackChannel('C1', text, 3)

    expect(sentText()).toBe(text)
  })
})

describe('Google Chat outbound text', () => {
  it('sends the space-wide mention as plain words and keeps user mentions', async () => {
    await sendToGoogleChatSpace('spaces/1', 'Hi <users/all> and <users/123>')

    expect(sentText()).toBe('Hi @all and <users/123>')
  })
})
