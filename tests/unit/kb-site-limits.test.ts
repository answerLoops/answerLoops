import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  dailyPageLimitForOrg,
  MAX_PAGES_PER_SITE,
  nextUtcDay,
  readSiteImportBudgets,
  sitePageCapForOrg,
  utcDay,
} from '@/lib/kb/site-limits'

const h = vi.hoisted(() => ({ orgIsOnAppTrial: vi.fn() }))
vi.mock('@/lib/billing/access', () => h)

const configuration = {
  KB_SITE_IMPORT_DAILY_PAGES: '800',
  KB_SITE_IMPORT_TRIAL_PAGES_PER_SITE: '30',
  KB_SITE_IMPORT_TRIAL_DAILY_PAGES: '80',
  KB_SITE_IMPORT_PLATFORM_DAILY_PAGES: '900',
} as const

afterEach(() => {
  vi.unstubAllEnvs()
  vi.resetAllMocks()
})

describe('website import budgets', () => {
  it('requires every budget to be configured in cloud', () => {
    for (const key of Object.keys(configuration)) {
      const env: Record<string, string | undefined> = { ...configuration, DEPLOYMENT_MODE: 'cloud' }
      delete env[key]
      expect(readSiteImportBudgets(env)).toEqual({ ok: false, missing: [key] })
    }
  })

  it.each(['0', '-1', 'not a number', '2.5', '1e2', 'Infinity'])('rejects an invalid budget %j in cloud', (value) => {
    expect(readSiteImportBudgets({
      ...configuration,
      DEPLOYMENT_MODE: 'cloud',
      KB_SITE_IMPORT_DAILY_PAGES: value,
    })).toEqual({ ok: false, missing: ['KB_SITE_IMPORT_DAILY_PAGES'] })
  })

  it('returns the configured limits as numbers, and allows unset limits when self-hosted', () => {
    expect(readSiteImportBudgets({
      ...configuration, DEPLOYMENT_MODE: 'cloud',
    })).toEqual({ ok: true, budgets: { dailyPages: 800, trialPagesPerSite: 30, trialDailyPages: 80, platformDailyPages: 900 } })
    expect(readSiteImportBudgets({ DEPLOYMENT_MODE: 'self-hosted' })).toEqual({
      ok: true,
      budgets: { dailyPages: null, trialPagesPerSite: null, trialDailyPages: null, platformDailyPages: null },
    })
  })

  it('uses the workspace trial entitlement for both effective limits', async () => {
    vi.stubEnv('DEPLOYMENT_MODE', 'cloud')
    for (const [variable, value] of Object.entries(configuration)) vi.stubEnv(variable, value)
    h.orgIsOnAppTrial.mockImplementation(async (orgId: number) => orgId === 19)
    expect(await sitePageCapForOrg(19)).toBe(30)
    expect(await dailyPageLimitForOrg(19)).toBe(80)
    expect(await sitePageCapForOrg(20)).toBe(MAX_PAGES_PER_SITE)
    expect(await dailyPageLimitForOrg(20)).toBe(800)
  })

  it('always rolls a daily limit over at midnight UTC', () => {
    const instant = new Date('2026-12-31T23:50:00-08:00')
    expect(utcDay(instant)).toBe('2027-01-01')
    expect(nextUtcDay(instant).toISOString()).toBe('2027-01-02T00:00:00.000Z')
  })
})

it('documents all four hosted allowance settings', async () => {
  const { readFileSync } = await import('node:fs')
  const docs = readFileSync('content/docs/reference/environment-variables.mdx', 'utf8')
  for (const name of [
    'KB_SITE_IMPORT_DAILY_PAGES',
    'KB_SITE_IMPORT_TRIAL_PAGES_PER_SITE',
    'KB_SITE_IMPORT_TRIAL_DAILY_PAGES',
    'KB_SITE_IMPORT_PLATFORM_DAILY_PAGES',
  ]) expect(docs).toContain(`| \`${name}\` |`)
})
