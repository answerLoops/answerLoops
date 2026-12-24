'use server'

import { z } from 'zod'
import { SdkError } from '@mendable/firecrawl-js'
import { isScrapeRateLimit, ScrapeEmptyError } from '@/lib/ingest/scrape-errors'
import { requireOrgAccess } from '@/lib/auth/org'
import { ingestValidatedUrl, IngestLimitError } from '@/lib/ingest/url'
import { enqueueKbSyncJob, findActiveSiteJob } from '@/lib/db/queries/kb-sync-jobs'
import { countSiteImports, recordSiteImport } from '@/lib/db/queries/kb-scrape-usage'
import { createOrGetSite, discardEmptySite } from '@/lib/db/queries/kb-url-sites'
import { readSiteImportBudgets, SITE_REIMPORTS_PER_DAY, SITE_START_LIMITS } from '@/lib/kb/site-limits'
import { assertImportableUrl, UrlValidationError } from '@/lib/ingest/url-validation'
import { rateLimitShared } from '@/lib/ratelimit'
import { NoAIProviderConfiguredError } from '@/lib/ai/models'
import { aiUnavailableMessage } from '@/lib/ai/errors'
import { logger } from '@/lib/logger'
import { MOCK_EXTERNALS } from '@/lib/mock-mode'

const Schema = z.object({
  url: z.string().url('Must be a valid URL').max(2048, 'URL is too long'),
  mode: z.enum(['page', 'site']),
})

// Each workspace can run 10 imports per 10 minutes. The key is distinct from
// the shared ingest request budget in lib/ingest/limits so the two counters
// never share a bucket.
const IMPORT_MAX = 10
const IMPORT_WINDOW_MS = 10 * 60_000

export interface IngestUrlResult {
  error?: string
  created?: number
  skipped?: number
  /** Sections left out because their exact text is already in the knowledge base. */
  duplicates?: number
  /** A website import was queued and runs in the background. */
  queued?: boolean
  jobId?: number
  siteId?: number
}

const SITE_REFUSALS = {
  too_many_sites: 'You can import up to 10 websites per workspace. Delete one to add another.',
  workspace_pages_full: 'This workspace has reached its limit of 10,000 website pages. Delete a site to make room.',
  invalid_path: 'That address cannot be imported as a site. Check the address and try again.',
} as const

function waitText(ms: number): string {
  const mins = Math.max(1, Math.ceil(ms / 60_000))
  if (mins < 60) return `${mins} minute${mins === 1 ? '' : 's'}`
  const hours = Math.ceil(mins / 60)
  return `${hours} hour${hours === 1 ? '' : 's'}`
}

/** Queue a website import and return at once; the pages are read in the background. */
async function queueSiteImport(orgId: number, checked: Awaited<ReturnType<typeof assertImportableUrl>>): Promise<IngestUrlResult> {
  if (!readSiteImportBudgets().ok) return { error: 'Website import is not configured.' }

  const created = await createOrGetSite(orgId, checked)
  if ('refused' in created) return { error: SITE_REFUSALS[created.refused] }
  const { site } = created
  const siteKey = `${site.host}${site.pathPrefix}`

  // A site that is already importing is joined, not started again, and costs no start.
  if (await findActiveSiteJob(orgId, site.id)) {
    const joined = await enqueueKbSyncJob({ orgId, kind: 'url_site', siteId: site.id, pullForward: true })
    if (joined) return { queued: true, jobId: joined.id, siteId: site.id }
  }

  const refuse = async (error: string): Promise<IngestUrlResult> => {
    if (created.created) await discardEmptySite(orgId, site.id)
    return { error }
  }
  const hourly = await rateLimitShared(`kb-site-start:h:${orgId}`, SITE_START_LIMITS.perHour, 3_600_000)
  if (!hourly.ok) return refuse(`Too many website imports started. Try again in ${waitText(hourly.retryAfterMs)}.`)
  const daily = await rateLimitShared(`kb-site-start:d:${orgId}`, SITE_START_LIMITS.perDay, 86_400_000)
  if (!daily.ok) return refuse(`Too many website imports started today. Try again in ${waitText(daily.retryAfterMs)}.`)
  if ((await countSiteImports(orgId, siteKey, 'import', 86_400_000)) >= SITE_REIMPORTS_PER_DAY) {
    return refuse(`This site was imported ${SITE_REIMPORTS_PER_DAY} times today. Try again tomorrow.`)
  }

  await recordSiteImport(orgId, siteKey, 'import')
  const job = await enqueueKbSyncJob({ orgId, kind: 'url_site', siteId: site.id, pullForward: true })
  if (!job || job.id === 0) return { error: 'The import could not be started. Try again in a moment.' }
  return { queued: true, jobId: job.id, siteId: site.id }
}

export async function ingestUrlAction(
  _prevState: unknown,
  formData: FormData,
): Promise<IngestUrlResult> {
  const access = await requireOrgAccess(['owner', 'admin'])
  if (!access.ok) return { error: access.error }
  const orgId = access.orgId

  if (!MOCK_EXTERNALS && !process.env.FIRECRAWL_API_KEY) {
    return { error: 'URL import is not configured for this workspace. Contact your administrator.' }
  }

  const parsed = Schema.safeParse(Object.fromEntries(formData))
  if (!parsed.success) return { error: parsed.error.issues[0].message }

  const { url, mode } = parsed.data

  if (mode === 'page') {
    const limit = await rateLimitShared(`kb-url-import:${orgId}`, IMPORT_MAX, IMPORT_WINDOW_MS)
    if (!limit.ok) {
      const mins = Math.ceil(limit.retryAfterMs / 60_000)
      return { error: `Import rate limit reached. Try again in ${mins} minute${mins === 1 ? '' : 's'}.` }
    }
  }

  try {
    // Check the address once, with a clear message, before any work starts.
    // The importers take the checked address so it is not looked up again.
    const checked = await assertImportableUrl(url, { resolveDns: !MOCK_EXTERNALS })
    if (mode === 'site') {
      return await queueSiteImport(orgId, checked)
    } else {
      const result = await ingestValidatedUrl(checked, orgId, url.trim())
      return { created: result.created, skipped: result.skipped ? 1 : 0, duplicates: result.duplicates ?? 0 }
    }
  } catch (err) {
    if (err instanceof IngestLimitError || err instanceof UrlValidationError) return { error: err.message }
    if (err instanceof NoAIProviderConfiguredError) {
      return { error: aiUnavailableMessage(err, 'No AI provider is set up for this workspace. Add one in Settings → AI Model, then import again.') }
    }
    const msg = err instanceof Error ? err.message : ''
    if (msg.includes('API key is missing') || msg.includes('AI_LoadAPIKeyError')) {
      return { error: 'No AI provider configured. Check the server default provider and API key environment variables, or configure a provider in Settings → AI Model.' }
    }
    if (isScrapeRateLimit(err)) {
      return { error: 'Import rate limit exceeded. Wait a minute and try again, or use Single page mode instead of Entire site.' }
    }
    // Scrape service errors were already logged where they happened.
    if (err instanceof SdkError || err instanceof ScrapeEmptyError) {
      return { error: 'Import failed. Check the URL and try again.' }
    }
    logger.error('ingest-url failed', {
      module: 'actions/ingest-url',
      orgId,
      errorName: err instanceof Error ? err.name : typeof err,
    })
    return { error: 'Import failed. Check the URL and try again.' }
  }
}
