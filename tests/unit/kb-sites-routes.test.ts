import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { GET as getSites } from '@/app/api/kb/sites/route'
import { POST as cancelSite } from '@/app/api/kb/sites/[id]/cancel/route'
import { GET as getSyncJob } from '@/app/api/kb/sync-jobs/route'

const h = vi.hoisted(() => ({
  requireOrgAccess: vi.fn(),
  listWebsiteSources: vi.fn(),
  getSiteForOrg: vi.fn(),
  getLatestKbSyncJob: vi.fn(),
  requestCancelKbSyncJob: vi.fn(),
  rateLimitShared: vi.fn(),
  logError: vi.fn(),
}))
vi.mock('@/lib/auth/org', () => ({ requireOrgAccess: h.requireOrgAccess }))
vi.mock('@/lib/db/queries/kb-url-sites', () => ({
  listWebsiteSources: h.listWebsiteSources,
  getSiteForOrg: h.getSiteForOrg,
}))
vi.mock('@/lib/db/queries/kb-sync-jobs', () => ({
  getLatestKbSyncJob: h.getLatestKbSyncJob,
  requestCancelKbSyncJob: h.requestCancelKbSyncJob,
}))
vi.mock('@/lib/ratelimit', () => ({ rateLimitShared: h.rateLimitShared }))
vi.mock('@/lib/logger', () => ({ logger: { error: h.logError } }))

const orgId = 17
const job = {
  id: 90,
  status: 'queued',
  detail: null,
  synced_count: 31,
  progress: 4,
  total: 20,
  current_item: 'Reference',
  created_at: '2026-12-18T01:10:00Z',
  finished_at: null,
  not_before: '2026-12-19T00:00:00Z',
}
const legacyProjection = {
  status: 'queued',
  detail: null,
  syncedCount: 31,
  progress: 4,
  total: 20,
  currentItem: 'Reference',
  createdAt: '2026-12-18T01:10:00Z',
  finishedAt: null,
}
const request = (query: string) => new NextRequest(`https://app.example.org/api/kb/sync-jobs?${query}`)

beforeEach(() => {
  vi.resetAllMocks()
  h.requireOrgAccess.mockResolvedValue({ ok: true, role: 'member', orgId })
  h.getSiteForOrg.mockResolvedValue({ status: 'active' })
  h.getLatestKbSyncJob.mockResolvedValue(job)
  h.requestCancelKbSyncJob.mockResolvedValue('requested')
  h.rateLimitShared.mockResolvedValue({ ok: true, retryAfterMs: 0, count: 1, resetAt: new Date() })
})

describe('GET /api/kb/sites', () => {
  it('returns the authorized member’s workspace site list even when a different workspace is supplied', async () => {
    const rows = [{ id: 9, rootUrl: 'https://docs.example.org', pathPrefix: '/guide' }]
    h.listWebsiteSources.mockResolvedValue(rows)
    const response = await getSites(new NextRequest('https://app.example.org/api/kb/sites?org_id=777'))
    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual(rows)
    expect(h.requireOrgAccess).toHaveBeenCalledWith()
    expect(h.listWebsiteSources).toHaveBeenCalledExactlyOnceWith(orgId)
  })

  it.each([
    { role: 'owner', canManage: 'true' },
    { role: 'admin', canManage: 'true' },
    { role: 'member', canManage: 'false' },
  ])('sets the management header from the $role workspace role', async ({ role, canManage }) => {
    h.requireOrgAccess.mockResolvedValue({ ok: true, role, orgId })
    h.listWebsiteSources.mockResolvedValue([])
    const response = await getSites(new NextRequest('https://app.example.org/api/kb/sites', {
      headers: { 'x-kb-sites-can-manage': 'true' },
    }))
    expect(response.status).toBe(200)
    expect(response.headers.get('x-kb-sites-can-manage')).toBe(canManage)
    await expect(response.json()).resolves.toEqual([])
  })

  it('keeps the empty list as an array', async () => {
    h.listWebsiteSources.mockResolvedValue([])
    const response = await getSites(new NextRequest('https://app.example.org/api/kb/sites'))
    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual([])
  })

  it('rejects unauthenticated requests before reading sites', async () => {
    h.requireOrgAccess.mockResolvedValue({ ok: false, error: 'Unauthorized' })
    const response = await getSites(new NextRequest('https://app.example.org/api/kb/sites'))
    expect(response.status).toBe(401)
    expect(h.listWebsiteSources).not.toHaveBeenCalled()
  })

  it('returns an internal error when loading the sites fails', async () => {
    h.listWebsiteSources.mockRejectedValue(new Error('Database unavailable'))
    const response = await getSites(new NextRequest('https://app.example.org/api/kb/sites'))
    expect(response.status).toBe(500)
    await expect(response.json()).resolves.toEqual({ error: 'Internal server error' })
    expect(h.logError).toHaveBeenCalledTimes(1)
  })
})

describe('GET /api/kb/sync-jobs for a site', () => {
  it('returns the legacy projection with the due time for a site in the member’s workspace', async () => {
    const response = await getSyncJob(request('kind=url_site&site_id=2147483647&org_id=777&repo_id=31'))
    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({ ...legacyProjection, notBefore: job.not_before })
    expect(h.getSiteForOrg).toHaveBeenCalledExactlyOnceWith(orgId, 2_147_483_647)
    expect(h.getLatestKbSyncJob).toHaveBeenCalledExactlyOnceWith(orgId, 'url_site', null, 2_147_483_647)
    expect(h.requireOrgAccess).toHaveBeenCalledWith()
  })

  it.each(['', 'site_id=', 'site_id=0', 'site_id=-1', 'site_id=%2B1', 'site_id=1.0',
    'site_id=1e1', 'site_id=%201', 'site_id=2147483648'])(
    'validates the site id before reading the workspace (%s)',
    async (query) => {
      const response = await getSyncJob(request(`kind=url_site&${query}`))
      expect(response.status).toBe(400)
      expect(h.getSiteForOrg).not.toHaveBeenCalled()
      expect(h.getLatestKbSyncJob).not.toHaveBeenCalled()
    },
  )

  it.each([null, { status: 'deleting' }])('treats unavailable sites alike (%j)', async (site) => {
    h.getSiteForOrg.mockResolvedValue(site)
    const response = await getSyncJob(request('kind=url_site&site_id=9'))
    expect(response.status).toBe(404)
    expect(h.getSiteForOrg).toHaveBeenCalledExactlyOnceWith(orgId, 9)
    expect(h.getLatestKbSyncJob).not.toHaveBeenCalled()
  })

  it('returns null for an active site that has no job', async () => {
    h.getLatestKbSyncJob.mockResolvedValue(null)
    const response = await getSyncJob(request('kind=url_site&site_id=9'))
    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toBeNull()
  })

  it('checks access before reading a site or a job', async () => {
    h.requireOrgAccess.mockResolvedValue({ ok: false, error: 'Unauthorized' })
    const response = await getSyncJob(request('kind=url_site&site_id=9'))
    expect(response.status).toBe(401)
    expect(h.getSiteForOrg).not.toHaveBeenCalled()
    expect(h.getLatestKbSyncJob).not.toHaveBeenCalled()
  })
})

describe('GET /api/kb/sync-jobs for an existing sync', () => {
  it.each([
    { kind: 'notion', query: 'kind=notion&site_id=abc', repoId: null },
    { kind: 'github_repo', query: 'kind=github_repo&repo_id=83&site_id=abc', repoId: 83 },
  ])('keeps the $kind projection and selection unchanged', async ({ kind, query, repoId }) => {
    const response = await getSyncJob(request(query))
    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual(legacyProjection)
    expect(h.getLatestKbSyncJob).toHaveBeenCalledExactlyOnceWith(orgId, kind, repoId)
    expect(h.getSiteForOrg).not.toHaveBeenCalled()
  })

  it.each(['kind=github_repo', 'kind=unknown', ''])('rejects invalid legacy queries (%s)', async (query) => {
    expect((await getSyncJob(request(query))).status).toBe(400)
    expect(h.getLatestKbSyncJob).not.toHaveBeenCalled()
  })
})

describe('POST /api/kb/sites/[id]/cancel', () => {
  const siteId = '29'
  const allowed = (role: 'admin' | 'owner' = 'owner') =>
    h.requireOrgAccess.mockResolvedValue({ ok: true, role, orgId })

  function cancel(id = siteId, body = '{"siteId":731,"orgId":92,"jobId":893}') {
    const req = new NextRequest(`https://app.example.org/api/kb/sites/${encodeURIComponent(id)}/cancel`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
    })
    return cancelSite(req, { params: Promise.resolve({ id }) })
  }

  it('requires an authenticated workspace before checking the site or the usage allowance', async () => {
    h.requireOrgAccess.mockResolvedValue({ ok: false, error: 'Unauthorized' })
    expect((await cancel()).status).toBe(401)
    expect(h.getSiteForOrg).not.toHaveBeenCalled()
    expect(h.rateLimitShared).not.toHaveBeenCalled()
    expect(h.requestCancelKbSyncJob).not.toHaveBeenCalled()
  })

  it('rejects ordinary members before checking the site or the usage allowance', async () => {
    expect((await cancel()).status).toBe(403)
    expect(h.getSiteForOrg).not.toHaveBeenCalled()
    expect(h.rateLimitShared).not.toHaveBeenCalled()
    expect(h.requestCancelKbSyncJob).not.toHaveBeenCalled()
  })

  it.each(['letters', '0', '-1', '1.0', '2147483648'])('rejects an invalid site id (%s) before lookup', async (id) => {
    allowed()
    expect((await cancel(id)).status).toBe(404)
    expect(h.getSiteForOrg).not.toHaveBeenCalled()
    expect(h.requestCancelKbSyncJob).not.toHaveBeenCalled()
  })

  it.each([null, { status: 'deleting' }])('returns 404 for a site unavailable to the workspace (%j)', async (site) => {
    allowed()
    h.getSiteForOrg.mockResolvedValue(site)
    expect((await cancel()).status).toBe(404)
    expect(h.getSiteForOrg).toHaveBeenCalledExactlyOnceWith(orgId, 29)
    expect(h.requestCancelKbSyncJob).not.toHaveBeenCalled()
  })

  it('returns 429 without cancelling when the workspace uses its allowance', async () => {
    allowed()
    h.rateLimitShared.mockResolvedValue({ ok: false, retryAfterMs: 5_000, count: 31, resetAt: new Date() })
    expect((await cancel()).status).toBe(429)
    expect(h.rateLimitShared).toHaveBeenCalledExactlyOnceWith('kb-site-control:17', 30, 3_600_000)
    expect(h.requestCancelKbSyncJob).not.toHaveBeenCalled()
  })

  it.each([
    { role: 'owner', status: 'cancelled' },
    { role: 'admin', status: 'requested' },
    { role: 'owner', status: 'not_active' },
  ] as const)('returns $status to a workspace $role and uses only the route site', async ({ role, status }) => {
    allowed(role)
    h.requestCancelKbSyncJob.mockResolvedValue(status)
    const response = await cancel()
    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({ status })
    expect(h.getSiteForOrg).toHaveBeenCalledExactlyOnceWith(orgId, 29)
    expect(h.rateLimitShared).toHaveBeenCalledExactlyOnceWith('kb-site-control:17', 30, 3_600_000)
    expect(h.requestCancelKbSyncJob).toHaveBeenCalledExactlyOnceWith(orgId, 29)
  })

  it('does not parse a body for the cancellation action', async () => {
    allowed('admin')
    const response = await cancel(siteId, 'not JSON')
    expect(response.status).toBe(200)
    expect(h.requestCancelKbSyncJob).toHaveBeenCalledExactlyOnceWith(orgId, 29)
  })
})
