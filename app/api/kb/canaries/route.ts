import { requireOrgAccess } from '@/lib/auth/org'
import {
  createCanaryWithinCap,
  getCanaryArticleTitles,
  listCanariesWithResults,
} from '@/lib/db/queries/kb-canaries'
import { MAX_CANARIES_PER_ORG, validateCanaryInput } from '@/lib/kb/canary'
import { logger } from '@/lib/logger'
import { getRequestId } from '@/lib/request-id'

export const dynamic = 'force-dynamic'

const MOD = 'api/kb/canaries'

/**
 * The workspace's canary questions with each one's latest result, the latest
 * run, and the titles of the articles those results point at. Anyone in the
 * workspace can read them; `canManage` says whether the caller can change them.
 */
export async function GET(request: Request) {
  try {
    const access = await requireOrgAccess()
    if (!access.ok) return Response.json({ error: access.error }, { status: 401 })
    const { canaries, latestRun } = await listCanariesWithResults(access.orgId)
    const articleIds = canaries.flatMap((c) => [
      ...(c.lastResult?.articleIds ?? []),
      ...(c.lastResult?.stale.map((s) => s.articleId) ?? []),
    ])
    const articles = await getCanaryArticleTitles(access.orgId, articleIds)
    return Response.json({
      canaries,
      latestRun,
      articles,
      limit: MAX_CANARIES_PER_ORG,
      canManage: access.role === 'owner' || access.role === 'admin',
    })
  } catch (err) {
    logger.error('failed to load canary questions', { module: MOD, requestId: getRequestId(request), error: err })
    return Response.json({ error: 'Internal server error' }, { status: 500 })
  }
}

/** Adds a canary question. Owners and admins only; capped per workspace. */
export async function POST(request: Request) {
  try {
    const access = await requireOrgAccess(['owner', 'admin'])
    if (!access.ok) return Response.json({ error: access.error }, { status: access.error === 'Unauthorized' ? 401 : 403 })

    const body = await request.json().catch(() => null)
    const parsed = validateCanaryInput(body ?? {})
    if (!parsed.ok) return Response.json({ error: parsed.error }, { status: 400 })

    const created = await createCanaryWithinCap(access.orgId, parsed.value, access.userId ?? null)
    if (!created.ok) {
      return Response.json(
        { error: `A workspace can have up to ${MAX_CANARIES_PER_ORG} canary questions. Delete one to add another.` },
        { status: 409 }
      )
    }
    return Response.json({ canary: created.canary }, { status: 201 })
  } catch (err) {
    logger.error('failed to create canary question', { module: MOD, requestId: getRequestId(request), error: err })
    return Response.json({ error: 'Internal server error' }, { status: 500 })
  }
}
