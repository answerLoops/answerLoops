import { beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'fs'
import path from 'path'
import { AUTO_SYNC_INTERVAL_DAYS, isAutoSyncInterval, nextAutoSyncAt } from '@/lib/kb/auto-sync-options'

// Automatic knowledge-base sync: the allowed choices, when the next run is due,
// the server action that saves a choice, and the wiring that makes it run on
// its own (the BOT_SECRET-gated route and the bot's hourly sweep). Which sources
// are due is SQL, covered in kb-auto-sync.postgres.test.ts.

const ROOT = process.cwd()
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf-8')

describe('the allowed intervals', () => {
  it('are 5, 10 and 30 days', () => {
    expect([...AUTO_SYNC_INTERVAL_DAYS]).toEqual([5, 10, 30])
  })

  it('accepts only those', () => {
    for (const days of [5, 10, 30]) expect(isAutoSyncInterval(days)).toBe(true)
    for (const bad of [0, 1, 7, 15, 31, -5, 5.5, '5', null, undefined, NaN]) expect(isAutoSyncInterval(bad)).toBe(false)
  })

  it('match what the database allows', () => {
    const migration = read('drizzle/0108_kb_auto_sync.sql')
    expect(migration).toContain('IN (5, 10, 30)')
  })
})

describe('nextAutoSyncAt', () => {
  const now = new Date('2026-12-12T12:00:00Z')

  it('is the last sync plus the interval', () => {
    expect(nextAutoSyncAt('2026-12-10T12:00:00Z', 5, now)?.toISOString()).toBe('2026-12-15T12:00:00.000Z')
    expect(nextAutoSyncAt('2026-11-12T12:00:00Z', 30, now)?.toISOString()).toBe('2026-12-12T12:00:00.000Z')
  })

  it('is now for a source that never synced, so it runs at the next check', () => {
    expect(nextAutoSyncAt(null, 10, now)).toEqual(now)
  })

  it('is null when automatic sync is off', () => {
    expect(nextAutoSyncAt('2026-12-10T12:00:00Z', null, now)).toBeNull()
    expect(nextAutoSyncAt(null, null, now)).toBeNull()
  })

  it('treats an unreadable date as never synced', () => {
    expect(nextAutoSyncAt('not a date', 5, now)).toEqual(now)
  })
})

const m = vi.hoisted(() => ({
  requireOrgAccess: vi.fn(),
  setRepoSyncInterval: vi.fn(async () => true),
  setNotionSyncInterval: vi.fn(async () => true),
}))
vi.mock('@/lib/auth/org', () => ({ requireOrgAccess: m.requireOrgAccess }))
vi.mock('@/lib/kb/auto-sync', () => ({
  setRepoSyncInterval: m.setRepoSyncInterval,
  setNotionSyncInterval: m.setNotionSyncInterval,
}))
vi.mock('next/cache', () => ({ refresh: vi.fn() }))

function form(fields: Record<string, string>): FormData {
  const fd = new FormData()
  for (const [k, v] of Object.entries(fields)) fd.set(k, v)
  return fd
}
const act = async (fields: Record<string, string>) =>
  (await import('@/lib/actions/kb-auto-sync')).setAutoSyncIntervalAction(null, form(fields))

describe('setAutoSyncIntervalAction', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    m.requireOrgAccess.mockResolvedValue({ ok: true, orgId: 3, userId: 7, role: 'admin' })
    m.setRepoSyncInterval.mockResolvedValue(true)
    m.setNotionSyncInterval.mockResolvedValue(true)
  })

  it('saves a repo interval for the signed-in org, only for owners and admins', async () => {
    expect(await act({ kind: 'github_repo', repoId: '12', days: '10' })).toBeNull()
    expect(m.requireOrgAccess).toHaveBeenCalledWith(['owner', 'admin'])
    expect(m.setRepoSyncInterval).toHaveBeenCalledWith(3, 12, 10)
  })

  it('turns a repo off', async () => {
    expect(await act({ kind: 'github_repo', repoId: '12', days: 'off' })).toBeNull()
    expect(m.setRepoSyncInterval).toHaveBeenCalledWith(3, 12, null)
  })

  it('saves the notion interval for the org, ignoring any repo id', async () => {
    expect(await act({ kind: 'notion', days: '30' })).toBeNull()
    expect(m.setNotionSyncInterval).toHaveBeenCalledWith(3, 30)
    expect(m.setRepoSyncInterval).not.toHaveBeenCalled()
  })

  it('refuses an interval that is not offered, without touching anything', async () => {
    for (const days of ['7', '1', '0', '-5', 'weekly', '']) {
      expect((await act({ kind: 'notion', days }))?.error).toBeTruthy()
    }
    expect(m.setNotionSyncInterval).not.toHaveBeenCalled()
    expect(m.requireOrgAccess).not.toHaveBeenCalled()
  })

  it('refuses a repo change that names no repo', async () => {
    expect((await act({ kind: 'github_repo', days: '5' }))?.error).toBeTruthy()
    expect(m.setRepoSyncInterval).not.toHaveBeenCalled()
  })

  it('passes on the refusal when the person is not an owner or admin', async () => {
    m.requireOrgAccess.mockResolvedValue({ ok: false, error: 'Forbidden' })
    expect(await act({ kind: 'notion', days: '5' })).toEqual({ error: 'Forbidden' })
    expect(m.setNotionSyncInterval).not.toHaveBeenCalled()
  })

  it('says so when the repo is not this org\'s or the connection is gone', async () => {
    m.setRepoSyncInterval.mockResolvedValue(false)
    expect(await act({ kind: 'github_repo', repoId: '99', days: '5' })).toEqual({ error: 'Source not found' })
  })
})

describe('what makes it run on its own', () => {
  it('has a BOT_SECRET-gated route that queues the due sources', () => {
    const src = read('app/api/kb/auto-sync/run/route.ts')
    expect(src).toContain('isPlatformBotRequest(request)')
    expect(src).toContain("return new Response('Unauthorized', { status: 401 })")
    expect(src).toContain('enqueueDueAutoSyncs()')
  })

  it('has the route on the public path list, since it is gated inside instead', () => {
    expect(read('auth.ts')).toContain("'/api/kb/auto-sync/run'")
  })

  it('has the bot call that route on an hourly sweep and start it with the others', () => {
    const bot = read('bot/index.ts')
    expect(bot).toContain('KB_AUTO_SYNC_SWEEP_INTERVAL_MS = 60 * 60 * 1000')
    expect(bot).toContain('/api/kb/auto-sync/run')
    expect(bot).toContain('Authorization: `Bearer ${botSecret}`')
    expect(bot).toMatch(/startDocsReprocessSweep\(\)\n\s+startKbAutoSyncSweep\(\)/)
  })

  it('checks GitHub repos by comparing the branch head to the last synced commit', () => {
    const src = read('lib/kb/auto-sync.ts')
    expect(src).toContain('getRepoHeadCommitSha')
    expect(src).toContain('syncedCommit')
    expect(src).toContain('githubRepoNeedsSync')
  })
})
