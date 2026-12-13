import fs from 'node:fs'
import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// POST /api/billing/overage/run: called hourly by the bot with BOT_SECRET to
// close the last month's Pro overage and invoice it.

const h = vi.hoisted(() => ({ run: vi.fn(), error: vi.fn() }))

beforeEach(() => {
  vi.resetModules()
  vi.unstubAllEnvs()
  h.run.mockReset().mockResolvedValue({ considered: 2, invoiced: 1, failed: 0, retryPending: false })
  h.error.mockReset()
  vi.doMock('@/lib/billing/overage-close', () => ({ runOverageClose: h.run }))
  vi.doMock('@/lib/logger', () => ({ logger: { error: h.error, warn: vi.fn(), info: vi.fn(), debug: vi.fn() } }))
})

async function post(authorized = true) {
  vi.doMock('@/lib/http/bearer-auth', () => ({ isPlatformBotRequest: () => authorized }))
  const { POST } = await import('@/app/api/billing/overage/run/route')
  return POST(new Request('https://x.test/api/billing/overage/run', { method: 'POST' }))
}

describe('POST /api/billing/overage/run', () => {
  it('route rejects without bot secret', async () => {
    expect((await post(false)).status).toBe(401)
    expect(h.run).not.toHaveBeenCalled()
  })

  it('self-hosted returns zero considered', async () => {
    vi.stubEnv('DEPLOYMENT_MODE', 'self-hosted')
    const res = await post()
    expect(await res.json()).toEqual({ ok: true, considered: 0, invoiced: 0, failed: 0, retryPending: false })
    expect(h.run).not.toHaveBeenCalled()
  })

  it('runs the close on cloud', async () => {
    vi.stubEnv('DEPLOYMENT_MODE', 'cloud')
    vi.stubEnv('STRIPE_SECRET_KEY', 'stripe-key-for-tests')
    vi.stubEnv('STRIPE_PRICE_PRO_OVERAGE', 'price_overage')
    const res = await post()
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true, considered: 2, invoiced: 1, failed: 0, retryPending: false })
  })

  it('refuses to snapshot on cloud without the overage price', async () => {
    vi.stubEnv('DEPLOYMENT_MODE', 'cloud')
    vi.stubEnv('STRIPE_SECRET_KEY', 'stripe-key-for-tests')
    vi.stubEnv('STRIPE_PRICE_PRO_OVERAGE', '')
    expect((await post()).status).toBe(500)
    expect(h.run).not.toHaveBeenCalled()
    expect(h.error).toHaveBeenCalled()
  })

  it('returns 500 when the run throws', async () => {
    vi.stubEnv('DEPLOYMENT_MODE', 'cloud')
    vi.stubEnv('STRIPE_SECRET_KEY', 'stripe-key-for-tests')
    vi.stubEnv('STRIPE_PRICE_PRO_OVERAGE', 'price_overage')
    h.run.mockRejectedValue(new Error('db down'))
    expect((await post()).status).toBe(500)
  })

  it('is reachable by the bot without a session, and the bot calls it hourly', () => {
    const auth = fs.readFileSync(path.join(process.cwd(), 'auth.ts'), 'utf-8')
    expect(auth).toContain("'/api/billing/overage/run'")
    const bot = fs.readFileSync(path.join(process.cwd(), 'bot/index.ts'), 'utf-8')
    expect(bot).toContain('/api/billing/overage/run')
    expect(bot).toMatch(/\n\s*startOverageCloseSweep\(\)/)
  })
})
