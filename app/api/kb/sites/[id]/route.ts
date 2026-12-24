import { requireOrgAccess } from '@/lib/auth/org'
import { getSiteForOrg } from '@/lib/db/queries/kb-url-sites'
import { requestSiteDeletion } from '@/lib/ingest/site/delete-site'
import { parseWebsiteId } from '@/lib/kb/site-id'
import { SITE_CONTROL_LIMIT } from '@/lib/kb/site-limits'
import { logger } from '@/lib/logger'
import { rateLimitShared } from '@/lib/ratelimit'
import { getRequestId } from '@/lib/request-id'

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const access = await requireOrgAccess()
    if (!access.ok) return Response.json({ error: access.error }, { status: 401 })
    if (access.role !== 'owner' && access.role !== 'admin') {
      return Response.json({ error: 'Only workspace owners and admins can delete websites.' }, { status: 403 })
    }

    const siteId = parseWebsiteId((await params).id)
    const site = siteId === null ? null : await getSiteForOrg(access.orgId, siteId)
    if (siteId === null || !site) {
      return Response.json({ error: 'Website not found' }, { status: 404 })
    }

    const limit = await rateLimitShared(`kb-site-control:${access.orgId}`, SITE_CONTROL_LIMIT.perHour, 3_600_000)
    if (!limit.ok) {
      return Response.json({ error: 'Too many website updates. Try again later.' }, { status: 429 })
    }

    const result = await requestSiteDeletion(access.orgId, siteId)
    if (result === 'not_found') return Response.json({ error: 'Website not found' }, { status: 404 })
    if (result === 'busy') {
      return Response.json(
        { error: 'This website is busy right now. Try again in a few seconds.' },
        { status: 503, headers: { 'Retry-After': '5' } },
      )
    }
    return Response.json({ status: 'deleting' }, { status: 202 })
  } catch (err) {
    logger.error('failed to delete website', {
      module: 'api/kb/sites/delete', requestId: getRequestId(request), error: err,
    })
    return Response.json({ error: 'Internal server error' }, { status: 500 })
  }
}
