import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import type { SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { GET } from '@/app/api/health/route'
import { BUDGET_ENV_VARS } from '@/lib/billing/platform-ai-budget-config'

const db = vi.hoisted(() => ({
  execute: vi.fn(async (_query: SQL) => []),
}))

vi.mock('@/lib/db/drizzle', () => ({ getDb: () => db }))
vi.mock('@/lib/logger', () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}))

describe('deployment readiness', () => {
  const { chat, embedding } = BUDGET_ENV_VARS.trial

  beforeEach(() => {
    db.execute.mockClear()
    vi.stubEnv('DEPLOYMENT_MODE', 'cloud')
    vi.stubEnv(chat, '2')
    vi.stubEnv(embedding, '0.05')
  })

  afterEach(() => vi.unstubAllEnvs())

  it.each([chat, embedding])('fails readiness if %s is missing', async (variable) => {
    vi.stubEnv(variable, undefined)
    const res = await GET()
    expect(res.status).toBe(503)
    expect(await res.json()).toEqual({ ok: false })
    expect(db.execute).not.toHaveBeenCalled()
  })

  it.each(['0', '-1', 'oops', '0.0000001', '1e308'])('fails readiness if a budget is %j', async (value) => {
    vi.stubEnv(chat, value)
    const res = await GET()
    expect(res.status).toBe(503)
    expect(await res.json()).toEqual({ ok: false })
    expect(db.execute).not.toHaveBeenCalled()
  })

  it('pings the database before returning healthy when both trial budgets are positive', async () => {
    const res = await GET()
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true })
    expect(db.execute).toHaveBeenCalledOnce()
    const [query] = db.execute.mock.calls[0]
    expect(new PgDialect().sqlToQuery(query).sql).toBe('select 1')
  })

  it('keeps self-hosted readiness independent of hosted trial budgets', async () => {
    vi.stubEnv('DEPLOYMENT_MODE', 'self-hosted')
    vi.stubEnv(chat, undefined)
    vi.stubEnv(embedding, undefined)
    const res = await GET()
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true })
    expect(db.execute).toHaveBeenCalledOnce()
  })

  it('never responds healthy when the database ping fails', async () => {
    const failure = new Error('database unavailable')
    db.execute.mockRejectedValueOnce(failure)
    await expect(GET()).rejects.toThrow(failure)
  })
})

const keepAlive = new URL('../../.github/workflows/keep-alive.yml', import.meta.url)

describe('.github/workflows/keep-alive.yml', () => {
  it('exists and is non-empty', () => {
    const src = readFileSync(keepAlive, 'utf-8')
    expect(src.trim().length).toBeGreaterThan(0)
  })

  it('has a schedule: cron trigger', () => {
    const src = readFileSync(keepAlive, 'utf-8')
    expect(src).toMatch(/schedule:\s*\n\s*-\s*cron:\s*['"][^'"]+['"]/)
  })

  it('declares an explicit, minimal permissions block instead of the default token grant', () => {
    const src = readFileSync(keepAlive, 'utf-8')
    // Per commit b0c4b2e ("fix: add explicit permissions block to the
    // keep-alive workflow"): Zizmor flagged the job for relying on the
    // default GITHUB_TOKEN permissions. The job only curls a public URL (no
    // checkout, no GITHUB_TOKEN use), so it was given an empty permissions
    // block rather than a broader explicit grant.
    expect(src).toMatch(/permissions:\s*\{\}/)
  })

  it('targets the /api/health endpoint', () => {
    const src = readFileSync(keepAlive, 'utf-8')
    expect(src).toContain('/api/health')
  })
})
