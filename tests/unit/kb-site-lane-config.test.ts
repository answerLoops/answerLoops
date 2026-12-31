import { describe, it, expect, vi } from 'vitest'

vi.mock('@/lib/db/drizzle', () => ({ getDb: vi.fn() }))

import { setUpSiteLane } from '../../bot/kb-site-lane-config'

describe('site lane start-up', () => {
  it('starts in a self-hosted install with no budget settings', () => {
    expect(setUpSiteLane({ BOT_SECRET: '<bot-secret>' }).start).toBe(true)
  })

  it('starts in cloud without importing the app service’s budget configuration', () => {
    expect(setUpSiteLane({ DEPLOYMENT_MODE: 'cloud', BOT_SECRET: '<bot-secret>' }).start).toBe(true)
  })

  it('does not start without the bot secret', () => {
    expect(setUpSiteLane({})).toEqual({ start: false, reason: 'bot_secret_missing' })
  })

  it('forwards a slice to the app with the secret and the abort signal', async () => {
    const fetchImpl = vi.fn(async () => new Response('{}', { status: 200 }))
    const setup = setUpSiteLane({ BOT_SECRET: 'shh', BOT_TARGET_URL: 'http://app:3000' }, fetchImpl as unknown as typeof fetch)
    if (!setup.start) throw new Error('lane should start')
    const signal = new AbortController().signal
    await setup.run({ id: 7 } as never, signal)
    expect(fetchImpl).toHaveBeenCalledWith('http://app:3000/api/kb/sync-jobs/run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer shh' },
      body: JSON.stringify({ jobId: 7 }),
      signal,
    })
  })

  it('treats a failed forward as a failed slice', async () => {
    const setup = setUpSiteLane({ BOT_SECRET: 's' }, (async () => new Response('no', { status: 500 })) as unknown as typeof fetch)
    if (!setup.start) throw new Error('lane should start')
    await expect(setup.run({ id: 1 } as never, new AbortController().signal)).rejects.toThrow('status 500')
  })
})
