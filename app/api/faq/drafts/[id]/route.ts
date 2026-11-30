import { requireOrgAccess } from '@/lib/auth/org'
import { discardFAQDraft } from '@/lib/db/queries/faq'
import { FAQ_MANAGER_ROLES, faqAccessStatus } from '@/lib/faq/access'
import { logger } from '@/lib/logger'
import { getRequestId } from '@/lib/request-id'

const MOD = 'api/faq/drafts/[id]'

/** Discards the FAQ draft waiting for review. Owners and admins only. */
export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const access = await requireOrgAccess(FAQ_MANAGER_ROLES)
  if (!access.ok) return Response.json({ error: access.error }, { status: faqAccessStatus(access.error) })

  const id = Number((await params).id)
  if (!Number.isInteger(id) || id < 1) return Response.json({ error: 'Invalid draft id' }, { status: 400 })

  try {
    const discarded = await discardFAQDraft(id, access.orgId)
    if (!discarded) return Response.json({ error: 'That draft is no longer waiting for review.' }, { status: 404 })
    return Response.json({ ok: true })
  } catch (err) {
    logger.error('faq draft discard failed', { module: MOD, requestId: getRequestId(req), orgId: access.orgId, error: err })
    return Response.json({ error: 'Internal server error' }, { status: 500 })
  }
}
