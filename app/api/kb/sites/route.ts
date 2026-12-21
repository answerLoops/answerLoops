import { requireOrgAccess } from '@/lib/auth/org'
import { listWebsiteSources } from '@/lib/db/queries/kb-url-sites'
import { logger } from '@/lib/logger'
import { getRequestId } from '@/lib/request-id'

export const dynamic = 'force-dynamic'

export async function GET(request: Request) {
  try {
    const access = await requireOrgAccess()
    if (!access.ok) return Response.json({ error: access.error }, { status: 401 })

    const canManage = access.role === 'owner' || access.role === 'admin'
    return Response.json(await listWebsiteSources(access.orgId), {
      headers: { 'Cache-Control': 'private, no-store', 'X-KB-Sites-Can-Manage': String(canManage) },
    })
  } catch (err) {
    logger.error('failed to list websites', { module: 'api/kb/sites', requestId: getRequestId(request), error: err })
    return Response.json({ error: 'Internal server error' }, { status: 500 })
  }
}
