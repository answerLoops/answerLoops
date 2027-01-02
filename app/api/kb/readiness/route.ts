import { requireOrgAccess } from '@/lib/auth/org'
import { getKnowledgeReadiness } from '@/lib/db/queries/kb-readiness'
import { logger } from '@/lib/logger'
import { getRequestId } from '@/lib/request-id'

export const dynamic = 'force-dynamic'

const MOD = 'api/kb/readiness'

/** Whether the workspace can already answer from its knowledge base. The setup wizard reads it on Seed KB and polls it while an import runs. */
export async function GET(request: Request) {
  try {
    const access = await requireOrgAccess()
    if (!access.ok) return Response.json({ error: access.error }, { status: 401 })
    return Response.json(await getKnowledgeReadiness(access.orgId))
  } catch (err) {
    logger.error('failed to load knowledge readiness', { module: MOD, requestId: getRequestId(request), error: err })
    return Response.json({ error: 'Internal server error' }, { status: 500 })
  }
}
