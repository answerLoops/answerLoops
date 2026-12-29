import type { NextRequest } from 'next/server'
import { requireOrgAccess } from '@/lib/auth/org'
import { getIntegration } from '@/lib/db/queries/integrations'
import { listPublicChannels } from '@/lib/slack/web-api'
import { logger } from '@/lib/logger'
import { getRequestId } from '@/lib/request-id'

const MOD = 'api/slack/channels'

// Long enough to page through a large workspace and sit out a short rate limit.
const LIST_BUDGET_MS = 30_000

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest) {
  const access = await requireOrgAccess(['owner', 'admin'])
  if (!access.ok) return Response.json({ error: access.error }, { status: access.error === 'Unauthorized' ? 401 : 403 })
  const orgId = access.orgId

  const integration = await getIntegration(orgId, 'slack')
  if (!integration?.bot_token) {
    return Response.json({ error: 'Slack not connected' }, { status: 400 })
  }

  try {
    const list = await listPublicChannels(integration.bot_token, Date.now() + LIST_BUDGET_MS)
    if (!list.ok) return Response.json({ error: list.error }, { status: 400 })

    const channels = list.channels
      .map((c) => ({ id: c.id, name: c.name, is_member: c.is_member, num_members: c.num_members }))
      .sort((a, b) => a.name.localeCompare(b.name))

    return Response.json(channels)
  } catch (err) {
    logger.error('slack channels fetch failed', { module: MOD, requestId: getRequestId(req), orgId, error: err })
    return Response.json({ error: 'Internal server error' }, { status: 500 })
  }
}
