import { requireOrgAccess } from '@/lib/auth/org'
import { getFAQDraft, getLatestFAQ } from '@/lib/db/queries/faq'
import { FAQ_MANAGER_ROLES, faqAccessStatus } from '@/lib/faq/access'
import { logger } from '@/lib/logger'
import { getRequestId } from '@/lib/request-id'

const MOD = 'api/faq'

/**
 * The workspace's live (published) FAQ, plus the draft waiting for review if
 * there is one. Every member can read both; `can_manage` says whether the
 * caller may publish or discard the draft.
 */
export async function GET(req: Request) {
  const access = await requireOrgAccess()
  if (!access.ok) return Response.json({ error: access.error }, { status: faqAccessStatus(access.error) })

  try {
    const [live, draft] = await Promise.all([getLatestFAQ(access.orgId), getFAQDraft(access.orgId)])
    return Response.json({
      live,
      draft,
      can_manage: (FAQ_MANAGER_ROLES as readonly string[]).includes(access.role),
    })
  } catch (err) {
    logger.error('faq lookup failed', { module: MOD, requestId: getRequestId(req), orgId: access.orgId, error: err })
    return Response.json({ error: 'Internal server error' }, { status: 500 })
  }
}
