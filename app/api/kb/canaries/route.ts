import { requireOrgAccess } from '@/lib/auth/org'
import {
  createCanaryWithinCap,
  getCanaryArticleTitles,
  getCanaryHoldSetting,
  listCanariesWithResults,
} from '@/lib/db/queries/kb-canaries'
import { MAX_CANARIES_PER_ORG, pinnableQuestion, validateCanaryInput } from '@/lib/kb/canary'
import { logger } from '@/lib/logger'
import { getRequestId } from '@/lib/request-id'

export const dynamic = 'force-dynamic'

const MOD = 'api/kb/canaries'

/**
 * The workspace's canary questions with each one's latest result, the latest
 * run, the titles of the articles those results point at, and whether
 * automatic replies are held while one fails. Anyone in the workspace can read
 * them; `canManage` says whether the caller can change them.
 *
 * `?pin=<articleId>` also returns `pinQuestion`, that article's question
 * without an import's page or file name in front, so "Pin as canary" can open
 * the form already filled in. It is null when the id
 * is not one of this workspace's articles, and only returned to someone who
 * can add canaries.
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
    const canManage = access.role === 'owner' || access.role === 'admin'
    const pinId = Number(new URL(request.url).searchParams.get('pin'))
    const wantsPin = canManage && Number.isInteger(pinId) && pinId > 0
    const [articles, holdAutoReplies, pinTitles] = await Promise.all([
      getCanaryArticleTitles(access.orgId, articleIds),
      getCanaryHoldSetting(access.orgId),
      wantsPin ? getCanaryArticleTitles(access.orgId, [pinId]) : Promise.resolve({} as Record<number, string>),
    ])
    return Response.json({
      canaries,
      latestRun,
      articles,
      limit: MAX_CANARIES_PER_ORG,
      canManage,
      holdAutoReplies,
      ...(wantsPin ? { pinQuestion: pinTitles[pinId] === undefined ? null : pinnableQuestion(pinTitles[pinId]) } : {}),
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
