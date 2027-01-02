import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { fetchMock } = vi.hoisted(() => ({
  fetchMock: vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(),
}))
vi.mock('@/lib/mock-mode', () => ({ MOCK_EXTERNALS: false }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('@/lib/db/queries/integrations', () => ({ getIntegration: vi.fn(async () => ({ bot_token: 'token' })) }))

import { sendToChannel } from '@/lib/discord/send'

const allowed = () => JSON.parse(String(fetchMock.mock.calls[0][1]?.body)).allowed_mentions

beforeEach(() => {
  fetchMock.mockReset()
  fetchMock.mockImplementation(async () => new Response(JSON.stringify({ id: '1' })))
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => {
  vi.unstubAllGlobals()
})

describe('sendToChannel role mentions', () => {
  it('lets only the given role be notified', async () => {
    await sendToChannel('C1', '<@&222> please review', 3, undefined, '222')

    expect(allowed()).toEqual({ parse: [], roles: ['222'], replied_user: true })
  })

  it.each([undefined, '', '@mods', '<@&222>'])('lists no role for %s', async (roleId) => {
    await sendToChannel('C1', 'hello', 3, undefined, roleId)

    expect(allowed()).toEqual({ parse: [], replied_user: true })
  })
})
