import { requireOrgAccess } from '@/lib/auth/org'
import { publishFAQDraft } from '@/lib/db/queries/faq'
import { FAQ_MANAGER_ROLES, faqAccessStatus } from '@/lib/faq/access'
import { logger } from '@/lib/logger'
import { getRequestId } from '@/lib/request-id'

const MOD = 'api/faq/drafts/[id]/publish'

/**
 * Publishes the FAQ draft, making it the FAQ the workspace serves on the FAQ
 * page, through the agent API and through MCP. Owners and admins only.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const access = await requireOrgAccess(FAQ_MANAGER_ROLES)
  if (!access.ok) return Response.json({ error: access.error }, { status: faqAccessStatus(access.error) })

  const id = Number((await params).id)
  if (!Number.isInteger(id) || id < 1) return Response.json({ error: 'Invalid draft id' }, { status: 400 })

  try {
    const published = await publishFAQDraft(id, access.orgId, access.userId)
    if (!published) return Response.json({ error: 'That draft is no longer waiting for review.' }, { status: 404 })
    return Response.json({ ok: true, snapshot_id: published.id })
  } catch (err) {
    logger.error('faq draft publish failed', { module: MOD, requestId: getRequestId(req), orgId: access.orgId, error: err })
    return Response.json({ error: 'Internal server error' }, { status: 500 })
  }
}
