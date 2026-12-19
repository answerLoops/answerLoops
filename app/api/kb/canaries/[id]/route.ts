import { requireOrgAccess } from '@/lib/auth/org'
import { deleteCanary, updateCanary } from '@/lib/db/queries/kb-canaries'
import { validateCanaryInput } from '@/lib/kb/canary'
import { logger } from '@/lib/logger'
import { getRequestId } from '@/lib/request-id'

export const dynamic = 'force-dynamic'

const MOD = 'api/kb/canaries/[id]'

function parseId(raw: string): number | null {
  const id = Number(raw)
  return Number.isInteger(id) && id > 0 ? id : null
}

/** Replaces a canary question. Owners and admins only. */
export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const access = await requireOrgAccess(['owner', 'admin'])
    if (!access.ok) return Response.json({ error: access.error }, { status: access.error === 'Unauthorized' ? 401 : 403 })
    const id = parseId((await params).id)
    if (!id) return Response.json({ error: 'Not found' }, { status: 404 })

    const body = await request.json().catch(() => null)
    const parsed = validateCanaryInput(body ?? {})
    if (!parsed.ok) return Response.json({ error: parsed.error }, { status: 400 })

    const canary = await updateCanary(access.orgId, id, parsed.value)
    if (!canary) return Response.json({ error: 'Not found' }, { status: 404 })
    return Response.json({ canary })
  } catch (err) {
    logger.error('failed to update canary question', { module: MOD, requestId: getRequestId(request), error: err })
    return Response.json({ error: 'Internal server error' }, { status: 500 })
  }
}

/** Deletes a canary question and its results. Owners and admins only. */
export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const access = await requireOrgAccess(['owner', 'admin'])
    if (!access.ok) return Response.json({ error: access.error }, { status: access.error === 'Unauthorized' ? 401 : 403 })
    const id = parseId((await params).id)
    if (!id) return Response.json({ error: 'Not found' }, { status: 404 })
    if (!(await deleteCanary(access.orgId, id))) return Response.json({ error: 'Not found' }, { status: 404 })
    return Response.json({ ok: true })
  } catch (err) {
    logger.error('failed to delete canary question', { module: MOD, requestId: getRequestId(request), error: err })
    return Response.json({ error: 'Internal server error' }, { status: 500 })
  }
}
