import { requireOrgAccess } from '@/lib/auth/org'
import { requestCancelKbSyncJob } from '@/lib/db/queries/kb-sync-jobs'
import { getSiteForOrg } from '@/lib/db/queries/kb-url-sites'
import { parseWebsiteId } from '@/lib/kb/site-id'
import { SITE_CONTROL_LIMIT } from '@/lib/kb/site-limits'
import { logger } from '@/lib/logger'
import { rateLimitShared } from '@/lib/ratelimit'
import { getRequestId } from '@/lib/request-id'

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const access = await requireOrgAccess()
    if (!access.ok) return Response.json({ error: access.error }, { status: 401 })
    if (access.role !== 'owner' && access.role !== 'admin') {
      return Response.json({ error: 'Only workspace owners and admins can stop imports.' }, { status: 403 })
    }

    const siteId = parseWebsiteId((await params).id)
    const site = siteId === null ? null : await getSiteForOrg(access.orgId, siteId)
    if (siteId === null || site?.status !== 'active') {
      return Response.json({ error: 'Website not found' }, { status: 404 })
    }

    const limit = await rateLimitShared(`kb-site-control:${access.orgId}`, SITE_CONTROL_LIMIT.perHour, 3_600_000)
    if (!limit.ok) {
      return Response.json({ error: 'Too many website updates. Try again later.' }, { status: 429 })
    }

    const status = await requestCancelKbSyncJob(access.orgId, siteId)
    return Response.json({ status })
  } catch (err) {
    logger.error('failed to stop website import', {
      module: 'api/kb/sites/cancel', requestId: getRequestId(request), error: err,
    })
    return Response.json({ error: 'Internal server error' }, { status: 500 })
  }
}
