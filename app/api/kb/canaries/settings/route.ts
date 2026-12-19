import { requireOrgAccess } from '@/lib/auth/org'
import { setCanaryHoldSetting } from '@/lib/db/queries/kb-canaries'
import { logger } from '@/lib/logger'
import { getRequestId } from '@/lib/request-id'

export const dynamic = 'force-dynamic'

const MOD = 'api/kb/canaries/settings'

/**
 * Turns "hold automatic replies while a canary question fails" on or off.
 * Owners and admins only. Body: `{ holdAutoReplies: boolean }`.
 */
export async function PATCH(request: Request) {
  try {
    const access = await requireOrgAccess(['owner', 'admin'])
    if (!access.ok) return Response.json({ error: access.error }, { status: access.error === 'Unauthorized' ? 401 : 403 })

    const body = (await request.json().catch(() => null)) as { holdAutoReplies?: unknown } | null
    if (typeof body?.holdAutoReplies !== 'boolean') {
      return Response.json({ error: 'Send holdAutoReplies as true or false.' }, { status: 400 })
    }
    await setCanaryHoldSetting(access.orgId, body.holdAutoReplies)
    logger.info('canary reply hold changed', { module: MOD, orgId: access.orgId, userId: access.userId, on: body.holdAutoReplies })
    return Response.json({ holdAutoReplies: body.holdAutoReplies })
  } catch (err) {
    logger.error('failed to change the canary reply hold', { module: MOD, requestId: getRequestId(request), error: err })
    return Response.json({ error: 'Internal server error' }, { status: 500 })
  }
}
