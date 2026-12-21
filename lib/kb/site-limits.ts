import { orgIsOnAppTrial } from '@/lib/billing/access'
import { KbSyncUserError } from '@/lib/kb-sync/errors'

export const MAX_PAGES_PER_SITE = 5_000
export const MAX_SITES_PER_WORKSPACE = 10
export const MAX_SITE_PAGES_PER_WORKSPACE = 10_000
export const MAX_CONCURRENCY_PER_HOST = 10
export const SITE_START_LIMITS = { perHour: 5, perDay: 20 } as const
export const SITE_REIMPORTS_PER_DAY = 3
export const SITE_RETRY_LIMITS = { perHour: 6, perSitePerDay: 3 } as const
export const SITE_CONTROL_LIMIT = { perHour: 30 } as const
export const MAX_SCRAPE_ATTEMPTS = 3
export const MAX_LIFETIME_SCRAPE_ATTEMPTS = 6
export const CRAWL_FALLBACK_MAX_PAGES = 1_000
export const CRAWL_FALLBACK_INTERVAL_MS = 7 * 24 * 60 * 60_000
export const MAX_USAGE_PAGES = 2_147_483_647

const budgetVariables = {
  dailyPages: 'KB_SITE_IMPORT_DAILY_PAGES',
  trialPagesPerSite: 'KB_SITE_IMPORT_TRIAL_PAGES_PER_SITE',
  trialDailyPages: 'KB_SITE_IMPORT_TRIAL_DAILY_PAGES',
  platformDailyPages: 'KB_SITE_IMPORT_PLATFORM_DAILY_PAGES',
} as const

export type SiteImportBudgets = Record<keyof typeof budgetVariables, number | null>

export function readSiteImportBudgets(env: Readonly<Record<string, string | undefined>> = process.env):
  { ok: true; budgets: SiteImportBudgets } | { ok: false; missing: string[] } {
  const missing: string[] = []
  const budgets: SiteImportBudgets = {
    dailyPages: null, trialPagesPerSite: null, trialDailyPages: null, platformDailyPages: null,
  }
  for (const key of Object.keys(budgetVariables) as (keyof SiteImportBudgets)[]) {
    const name = budgetVariables[key]
    const raw = env[name]?.trim()
    if (!raw && env.DEPLOYMENT_MODE !== 'cloud') continue
    const value = Number(raw)
    if (raw && /^[1-9]\d*$/.test(raw) && Number.isSafeInteger(value) && value <= MAX_USAGE_PAGES) budgets[key] = value
    else missing.push(name)
  }
  return missing.length ? { ok: false, missing } : { ok: true, budgets }
}

export class SiteImportNotConfiguredError extends KbSyncUserError {
  constructor() {
    super('Website import is not configured.')
  }
}

export async function siteLimitsForOrg(orgId: number) {
  const result = readSiteImportBudgets()
  if (!result.ok) throw new SiteImportNotConfiguredError()
  const { budgets } = result
  const trial = (budgets.trialPagesPerSite !== null || budgets.trialDailyPages !== null) && await orgIsOnAppTrial(orgId)
  return {
    pageCap: Math.min(MAX_PAGES_PER_SITE, (trial ? budgets.trialPagesPerSite : null) ?? MAX_PAGES_PER_SITE),
    dailyPages: trial ? budgets.trialDailyPages ?? budgets.dailyPages : budgets.dailyPages,
    platformDailyPages: budgets.platformDailyPages,
  }
}

export async function sitePageCapForOrg(orgId: number): Promise<number> {
  return (await siteLimitsForOrg(orgId)).pageCap
}

export async function dailyPageLimitForOrg(orgId: number): Promise<number | null> {
  return (await siteLimitsForOrg(orgId)).dailyPages
}

export function utcDay(now = new Date()): string {
  return now.toISOString().slice(0, 10)
}

export function nextUtcDay(now = new Date()): Date {
  const next = new Date(now)
  next.setUTCHours(24, 0, 0, 0)
  return next
}
