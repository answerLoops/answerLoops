import { type NextRequest, NextResponse } from 'next/server'
import { requireOrgAccess } from '@/lib/auth/org'
import { getLatestKbSyncJob, type KbSyncJob } from '@/lib/db/queries/kb-sync-jobs'
import { getSiteForOrg } from '@/lib/db/queries/kb-url-sites'
import { logger } from '@/lib/logger'
import { getRequestId } from '@/lib/request-id'

export const dynamic = 'force-dynamic'

const MOD = 'api/kb/sync-jobs'

// Latest KB sync job for a source — the KB page polls this while a sync is
// queued or running.
export async function GET(req: NextRequest) {
  try {
    const access = await requireOrgAccess()
    if (!access.ok) return NextResponse.json({ error: access.error }, { status: 401 })

    const kind = req.nextUrl.searchParams.get('kind')
    if (kind !== 'notion' && kind !== 'github_repo' && kind !== 'url_site') {
      return NextResponse.json({ error: 'Invalid kind' }, { status: 400 })
    }
    const repoIdParam = req.nextUrl.searchParams.get('repo_id')
    const repoId = repoIdParam ? Number(repoIdParam) : null
    if (kind === 'github_repo' && !repoId) {
      return NextResponse.json({ error: 'Missing repo_id' }, { status: 400 })
    }

    if (kind === 'url_site') {
      const siteIdParam = req.nextUrl.searchParams.get('site_id')
      const siteId = Number(siteIdParam)
      if (!siteIdParam || !/^[0-9]+$/.test(siteIdParam) || siteId < 1 || siteId > 2_147_483_647) {
        return NextResponse.json({ error: 'Invalid site_id' }, { status: 400 })
      }
      const site = await getSiteForOrg(access.orgId, siteId)
      if (site?.status !== 'active') {
        return NextResponse.json({ error: 'Website not found' }, { status: 404 })
      }
      const job = await getLatestKbSyncJob(access.orgId, kind, null, siteId)
      return NextResponse.json(job ? { ...jobStatus(job), notBefore: job.not_before } : null)
    }

    const job = await getLatestKbSyncJob(access.orgId, kind, repoId)
    if (!job) return NextResponse.json(null)

    return NextResponse.json(jobStatus(job))
  } catch (err) {
    logger.error('failed to load latest KB sync job', { module: MOD, requestId: getRequestId(req), error: err })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

function jobStatus(job: KbSyncJob) {
  return {
    status: job.status,
    detail: job.detail,
    syncedCount: job.synced_count,
    progress: job.progress,
    total: job.total,
    currentItem: job.current_item,
    createdAt: job.created_at,
    finishedAt: job.finished_at,
  }
}
