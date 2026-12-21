import { describe, it, expect, vi } from 'vitest'

vi.mock('@/lib/db/drizzle', () => ({ getDb: vi.fn() }))

import { setUpSiteLane } from '../../bot/kb-site-lane-config'

const budgets = {
  KB_SITE_IMPORT_DAILY_PAGES: '10',
  KB_SITE_IMPORT_TRIAL_PAGES_PER_SITE: '10',
  KB_SITE_IMPORT_TRIAL_DAILY_PAGES: '10',
  KB_SITE_IMPORT_PLATFORM_DAILY_PAGES: '10',
}

describe('site lane start-up', () => {
  it('starts in a self-hosted install with no budget settings', () => {
    expect(setUpSiteLane({ BOT_SECRET: 's' }).start).toBe(true)
  })

  it('starts in a cloud deployment with all four budget settings', () => {
    expect(setUpSiteLane({ DEPLOYMENT_MODE: 'cloud', BOT_SECRET: 's', ...budgets }).start).toBe(true)
  })

  it('does not start in a cloud deployment with one budget setting missing, and names it', () => {
    const { KB_SITE_IMPORT_TRIAL_DAILY_PAGES: _removed, ...rest } = budgets
    expect(setUpSiteLane({ DEPLOYMENT_MODE: 'cloud', BOT_SECRET: 's', ...rest })).toEqual({
      start: false,
      reason: 'budget_settings_missing',
      missing: ['KB_SITE_IMPORT_TRIAL_DAILY_PAGES'],
    })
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
