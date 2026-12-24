import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'fs'
import path from 'path'

// Wiring checks for the website import lane that need no database: the run
// route's access check, the bot's lane gate, the lane's HTTP forwarding, the
// slice runner's settings gate and the documented settings.

const h = vi.hoisted(() => ({
  getKbSyncJob: vi.fn(),
  getSiteForOrg: vi.fn(),
}))
vi.mock('@/lib/db/drizzle', () => ({ getDb: vi.fn() }))
vi.mock('@/lib/db/queries/kb-sync-jobs', () => ({
  getKbSyncJob: h.getKbSyncJob,
  finishKbSyncJob: vi.fn(),
  isKbSyncCancelRequested: vi.fn(),
  requeueKbSyncJob: vi.fn(),
  updateKbSyncJobProgress: vi.fn(),
}))
vi.mock('@/lib/db/queries/kb-url-sites', () => ({ getSiteForOrg: h.getSiteForOrg }))
vi.mock('@/lib/ingest/site/discover', () => ({ CRAWL_REMOTE_PREFIX: 'crawl:', discoverSite: vi.fn() }))
vi.mock('@/lib/ingest/site/ingest', () => ({ ingestScrapedPages: vi.fn() }))
vi.mock('@/lib/ingest/site/scrape', () => ({
  collectBatch: vi.fn(),
  collectCrawl: vi.fn(),
  concurrencyFor: vi.fn(),
  pollBatch: vi.fn(),
  startNextBatch: vi.fn(),
}))
vi.mock('@/lib/ingest/site/scrape-client', () => ({ scrapeClient: vi.fn() }))
vi.mock('@/lib/ingest/scrape-errors', () => ({ logScrapeError: vi.fn() }))
vi.mock('@/lib/kb/canary-runner', () => ({ runCanaries: vi.fn() }))
vi.mock('@/lib/billing/access', () => ({ orgIsOnAppTrial: vi.fn() }))
vi.mock('@/lib/logger', () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }))

import { setUpSiteLane } from '../../bot/kb-site-lane-config'
import { runSiteSlice } from '@/lib/ingest/site/run-slice'
import { SiteImportNotConfiguredError } from '@/lib/kb/site-limits'

const ROOT = process.cwd()
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf-8')

const SETTINGS = [
  'KB_SITE_IMPORT_DAILY_PAGES',
  'KB_SITE_IMPORT_TRIAL_PAGES_PER_SITE',
  'KB_SITE_IMPORT_TRIAL_DAILY_PAGES',
  'KB_SITE_IMPORT_PLATFORM_DAILY_PAGES',
]

describe('run route access for website imports', () => {
  const src = read('app/api/kb/sync-jobs/run/route.ts')

  it('checks the bot secret before reading the body or looking up any job', () => {
    const auth = src.indexOf('isPlatformBotRequest(request)')
    expect(auth).toBeGreaterThan(-1)
    expect(auth).toBeLessThan(src.indexOf('request.json()'))
    expect(auth).toBeLessThan(src.indexOf('getKbSyncJob('))
    expect(auth).toBeLessThan(src.indexOf('runSiteJob('))
  })

  it('only hands a job to the slice runner after confirming it is running', () => {
    const running = src.indexOf("job.status !== 'running'")
    const site = src.indexOf("job.kind === 'url_site'")
    expect(running).toBeGreaterThan(-1)
    expect(running).toBeLessThan(site)
  })

  it('passes the request abort signal and the claim attempt to the site runner', () => {
    expect(src).toContain('runSiteJob(job.id, job.attempts, request.signal)')
    expect(src).toContain('runSiteSlice(jobId, { signal })')
  })

  it('answers a lost lease with a 200 and does not touch the job row', () => {
    const fn = src.slice(src.indexOf('async function runSiteJob'), src.indexOf('function userFacingFailure'))
    const lost = fn.slice(fn.indexOf('KbSyncLeaseLostError'), fn.indexOf('finishKbSyncJob'))
    expect(lost).toContain('superseded: true')
    expect(lost).not.toContain('finishKbSyncJob')
  })
})

describe('bot start-up gate for the website import lane', () => {
  const src = read('bot/index.ts')

  it('decides the lane once from the process environment', () => {
    expect(src).toContain("import { setUpSiteLane } from './kb-site-lane-config'")
    expect(src).toContain('setUpSiteLane(process.env)')
  })

  it('logs the reason and the missing names when the lane stays off', () => {
    expect(src).toContain('site import lane not started: budget settings missing')
    expect(src).toContain('site import lane not started: bot secret missing')
    expect(src).toContain('missing: siteLane.missing')
  })

  it('passes the processor to main only when the lane starts', () => {
    expect(src).toContain('main(siteLane.start ? siteLane.run : undefined)')
    expect(src).toMatch(/runSite \? startKbSiteLane\(\{ run: runSite \}\) : null/)
  })

  it('a lane that stays off does not stop the bot from starting', () => {
    const gate = src.slice(src.indexOf('setUpSiteLane(process.env)'), src.indexOf('main(siteLane'))
    expect(gate).not.toContain('process.exit')
    expect(gate).not.toContain('throw')
  })
})

describe('site lane forwarding', () => {
  const job = { id: 9 } as never
  const signal = new AbortController().signal

  it('falls back to the local app address when no target is set', async () => {
    const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit) => new Response('{}', { status: 200 }))
    const setup = setUpSiteLane({ BOT_SECRET: '<bot-secret>' }, fetchImpl as unknown as typeof fetch)
    if (!setup.start) throw new Error('lane should start')
    await setup.run(job, signal)
    expect(fetchImpl.mock.calls[0]?.[0]).toBe('http://localhost:3000/api/kb/sync-jobs/run')
  })

  it.each([401, 404, 502])('rejects with the status when the app answers %i', async (status) => {
    const setup = setUpSiteLane({ BOT_SECRET: '<bot-secret>' }, (async () => new Response('', { status })) as unknown as typeof fetch)
    if (!setup.start) throw new Error('lane should start')
    await expect(setup.run(job, signal)).rejects.toThrow(`status ${status}`)
  })

  it('lets a network error reach the scheduler', async () => {
    const setup = setUpSiteLane({ BOT_SECRET: '<bot-secret>' }, (async () => { throw new TypeError('network down') }) as unknown as typeof fetch)
    if (!setup.start) throw new Error('lane should start')
    await expect(setup.run(job, signal)).rejects.toThrow('network down')
  })

  it('lets an aborted request reach the scheduler', async () => {
    const controller = new AbortController()
    controller.abort()
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.signal?.aborted) throw new DOMException('aborted', 'AbortError')
      return new Response('{}')
    })
    const setup = setUpSiteLane({ BOT_SECRET: '<bot-secret>' }, fetchImpl as unknown as typeof fetch)
    if (!setup.start) throw new Error('lane should start')
    await expect(setup.run(job, controller.signal)).rejects.toThrow('aborted')
  })

  it('reports settings before the secret when both are missing in a cloud deployment', () => {
    expect(setUpSiteLane({ DEPLOYMENT_MODE: 'cloud' })).toMatchObject({ start: false, reason: 'budget_settings_missing', missing: SETTINGS })
  })

  it.each(['0', '-3', '1.5', 'abc', '1e3'])('treats %j as a missing budget setting in a cloud deployment', (bad) => {
    const env = { DEPLOYMENT_MODE: 'cloud', BOT_SECRET: '<bot-secret>', ...Object.fromEntries(SETTINGS.map((n) => [n, '5'])), KB_SITE_IMPORT_DAILY_PAGES: bad }
    expect(setUpSiteLane(env)).toEqual({ start: false, reason: 'budget_settings_missing', missing: ['KB_SITE_IMPORT_DAILY_PAGES'] })
  })
})

describe('slice runner settings gate', () => {
  const job = { id: 1, org_id: 4, kind: 'url_site', status: 'running', site_id: 2, attempts: 1 }

  beforeEach(() => {
    vi.resetAllMocks()
    vi.stubEnv('DEPLOYMENT_MODE', 'cloud')
    for (const name of SETTINGS) vi.stubEnv(name, '')
    h.getKbSyncJob.mockResolvedValue(job)
    h.getSiteForOrg.mockResolvedValue({ id: 2, orgId: 4, host: 'docs.example.org' })
  })
  afterEach(() => vi.unstubAllEnvs())

  it('refuses to run a slice in a cloud deployment with the budget settings unset', async () => {
    await expect(runSiteSlice(1)).rejects.toBeInstanceOf(SiteImportNotConfiguredError)
  })

  it('does not check settings for a job that is not running', async () => {
    h.getKbSyncJob.mockResolvedValue({ ...job, status: 'queued' })
    await expect(runSiteSlice(1)).resolves.toEqual({ done: false, cancelled: false, created: 0, failed: 0 })
  })

  it('does nothing for a job of another kind', async () => {
    h.getKbSyncJob.mockResolvedValue({ ...job, kind: 'notion' })
    await expect(runSiteSlice(1)).resolves.toMatchObject({ done: false, created: 0 })
    expect(h.getSiteForOrg).not.toHaveBeenCalled()
  })
})

describe('website import settings in the docs', () => {
  const names = [...SETTINGS, 'KB_SITE_IMPORT_WORKERS', 'FIRECRAWL_MAX_CONCURRENCY']

  it.each(names)('%s is in the environment variable reference', (name) => {
    expect(read('content/docs/reference/environment-variables.mdx')).toContain(`\`${name}\``)
  })

  it('the production guide explains the lane gate and names the bot secret', () => {
    const doc = read('content/docs/self-hosting/production.mdx')
    expect(doc).toContain('`BOT_SECRET`')
    expect(doc).toContain('`KB_SITE_IMPORT_*`')
    expect(doc).toMatch(/leaves the lane off/)
  })

  it('every setting the lane gate reads is spelled the same in code and docs', () => {
    const code = read('lib/kb/site-limits.ts')
    for (const name of SETTINGS) expect(code).toContain(`'${name}'`)
  })
})
