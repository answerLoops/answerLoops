import { requireOrgAccess } from '@/lib/auth/org'
import { countSiteImports, recordSiteImport } from '@/lib/db/queries/kb-scrape-usage'
import { enqueueKbSyncJob, findActiveSiteJob } from '@/lib/db/queries/kb-sync-jobs'
import { getSiteForOrg, retryFailedSitePages } from '@/lib/db/queries/kb-url-sites'
import { assertImportableUrl } from '@/lib/ingest/url-validation'
import { parseWebsiteId } from '@/lib/kb/site-id'
import { SITE_RETRY_LIMITS } from '@/lib/kb/site-limits'
import { logger } from '@/lib/logger'
import { MOCK_EXTERNALS } from '@/lib/mock-mode'
import { rateLimitShared } from '@/lib/ratelimit'
import { getRequestId } from '@/lib/request-id'

const DAY_MS = 86_400_000

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const access = await requireOrgAccess()
    if (!access.ok) return Response.json({ error: access.error }, { status: 401 })
    if (access.role !== 'owner' && access.role !== 'admin') {
      return Response.json({ error: 'Only workspace owners and admins can retry imports.' }, { status: 403 })
    }

    const siteId = parseWebsiteId((await params).id)
    const site = siteId === null ? null : await getSiteForOrg(access.orgId, siteId)
    if (siteId === null || site?.status !== 'active') {
      return Response.json({ error: 'Website not found' }, { status: 404 })
    }

    if (await findActiveSiteJob(access.orgId, siteId)) {
      return Response.json({ error: 'This site is already importing. Wait for it to finish, then retry.' }, { status: 409 })
    }

    const limit = await rateLimitShared(`kb-site-retry:${access.orgId}`, SITE_RETRY_LIMITS.perHour, 3_600_000)
    if (!limit.ok) {
      return Response.json({ error: 'Too many retries. Try again later.' }, { status: 429 })
    }
    const siteKey = `${site.host}${site.pathPrefix}`
    if ((await countSiteImports(access.orgId, siteKey, 'retry', DAY_MS)) >= SITE_RETRY_LIMITS.perSitePerDay) {
      return Response.json(
        { error: `This site was retried ${SITE_RETRY_LIMITS.perSitePerDay} times today. Try again tomorrow.` },
        { status: 429 },
      )
    }

    try {
      await assertImportableUrl(site.rootUrl, { resolveDns: !MOCK_EXTERNALS })
    } catch {
      return Response.json({ error: 'That address can no longer be imported. Check the address and try again.' }, { status: 400 })
    }

    const retried = await retryFailedSitePages(access.orgId, siteId)
    if (retried === 0) {
      return Response.json({ error: 'No pages on this site can be retried.' }, { status: 409 })
    }
    await recordSiteImport(access.orgId, siteKey, 'retry')
    const job = await enqueueKbSyncJob({ orgId: access.orgId, kind: 'url_site', siteId, pullForward: true })
    if (!job) return Response.json({ error: 'Website not found' }, { status: 404 })
    return Response.json({ jobId: job.id, retried }, { status: 202 })
  } catch (err) {
    logger.error('failed to retry website import', {
      module: 'api/kb/sites/retry', requestId: getRequestId(request), error: err,
    })
    return Response.json({ error: 'Internal server error' }, { status: 500 })
  }
}
