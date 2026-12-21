import { NextRequest } from 'next/server'
import { z } from 'zod'
import { requireOrgAccess } from '@/lib/auth/org'
import { bulkDeleteKb } from '@/lib/db/queries/kb-bulk-delete'
import { MAX_ARTICLE_ID } from '@/lib/db/queries/kb-list'
import { logger } from '@/lib/logger'
import { getRequestId } from '@/lib/request-id'

const MOD = 'api/kb/bulk-delete'

const bodySchema = z.object({
  kind: z.enum(['article', 'source']),
  ids: z.array(z.number().int().positive().max(MAX_ARTICLE_ID)).min(1).max(500),
})

/** Deletes up to 500 articles or sources in one request. Owners and admins only. */
export async function POST(req: NextRequest) {
  try {
    const access = await requireOrgAccess(['owner', 'admin'])
    if (!access.ok) return Response.json({ error: access.error }, { status: access.error === 'Unauthorized' ? 401 : 403 })

    let raw: unknown
    try {
      raw = await req.json()
    } catch {
      return Response.json({ error: 'Invalid request' }, { status: 400 })
    }
    const parsed = bodySchema.safeParse(raw)
    if (!parsed.success) return Response.json({ error: 'Invalid request' }, { status: 400 })

    const deleted = await bulkDeleteKb(access.orgId, parsed.data.kind, parsed.data.ids)
    return Response.json({ deleted })
  } catch (err) {
    logger.error('failed to bulk delete KB items', { module: MOD, requestId: getRequestId(req), error: err })
    return Response.json({ error: 'Internal server error' }, { status: 500 })
  }
}
