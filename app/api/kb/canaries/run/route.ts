import { requireOrgAccess } from '@/lib/auth/org'
import { runCanaries } from '@/lib/kb/canary-runner'
import { rateLimitShared } from '@/lib/ratelimit'
import { logger } from '@/lib/logger'
import { getRequestId } from '@/lib/request-id'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const MOD = 'api/kb/canaries/run'

// Each run spends one embedding call per canary, so on-demand runs are paced.
const RUNS_PER_WINDOW = 10
const RUN_WINDOW_MS = 60 * 60_000

/**
 * Runs the workspace's canary questions now and returns the outcome. Owners
 * and admins only. A run already going (after a sync, say) is not doubled up:
 * the response says so and the page picks up that run's results.
 */
export async function POST(request: Request) {
  try {
    const access = await requireOrgAccess(['owner', 'admin'])
    if (!access.ok) return Response.json({ error: access.error }, { status: access.error === 'Unauthorized' ? 401 : 403 })

    const limit = await rateLimitShared(`kb-canary-run:${access.orgId}`, RUNS_PER_WINDOW, RUN_WINDOW_MS)
    if (!limit.ok) {
      const mins = Math.max(1, Math.ceil(limit.retryAfterMs / 60_000))
      return Response.json(
        { error: `Canary questions were checked several times recently. Try again in ${mins} minute${mins === 1 ? '' : 's'}.` },
        { status: 429 }
      )
    }

    const summary = await runCanaries(access.orgId, { trigger: 'manual', startedBy: access.userId ?? null })
    if (!summary) return Response.json({ ran: false })
    return Response.json({ ran: true, summary })
  } catch (err) {
    logger.error('failed to run canary questions', { module: MOD, requestId: getRequestId(request), error: err })
    return Response.json({ error: 'Internal server error' }, { status: 500 })
  }
}
