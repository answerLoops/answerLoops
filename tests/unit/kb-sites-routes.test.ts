import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { GET as getSites } from '@/app/api/kb/sites/route'
import { POST as cancelSite } from '@/app/api/kb/sites/[id]/cancel/route'
import { POST as retrySite } from '@/app/api/kb/sites/[id]/retry/route'
import { DELETE as deleteSite } from '@/app/api/kb/sites/[id]/route'
import { GET as getSyncJob } from '@/app/api/kb/sync-jobs/route'

const h = vi.hoisted(() => ({
  requireOrgAccess: vi.fn(),
  listWebsiteSources: vi.fn(),
  getSiteForOrg: vi.fn(),
  getLatestKbSyncJob: vi.fn(),
  requestCancelKbSyncJob: vi.fn(),
  findActiveSiteJob: vi.fn(),
  enqueueKbSyncJob: vi.fn(),
  retryFailedSitePages: vi.fn(),
  countSiteImports: vi.fn(),
  recordSiteImport: vi.fn(),
  assertImportableUrl: vi.fn(),
  requestSiteDeletion: vi.fn(),
  rateLimitShared: vi.fn(),
  logError: vi.fn(),
}))
vi.mock('@/lib/auth/org', () => ({ requireOrgAccess: h.requireOrgAccess }))
vi.mock('@/lib/db/queries/kb-url-sites', () => ({
  listWebsiteSources: h.listWebsiteSources,
  getSiteForOrg: h.getSiteForOrg,
  retryFailedSitePages: h.retryFailedSitePages,
}))
vi.mock('@/lib/db/queries/kb-scrape-usage', () => ({
  countSiteImports: h.countSiteImports,
  recordSiteImport: h.recordSiteImport,
}))
vi.mock('@/lib/ingest/site/delete-site', () => ({ requestSiteDeletion: h.requestSiteDeletion }))
vi.mock('@/lib/ingest/url-validation', () => ({ assertImportableUrl: h.assertImportableUrl }))
vi.mock('@/lib/db/queries/kb-sync-jobs', () => ({
  getLatestKbSyncJob: h.getLatestKbSyncJob,
  requestCancelKbSyncJob: h.requestCancelKbSyncJob,
  findActiveSiteJob: h.findActiveSiteJob,
  enqueueKbSyncJob: h.enqueueKbSyncJob,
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
  h.getSiteForOrg.mockResolvedValue({ status: 'active', rootUrl: 'https://docs.example.org/guide', host: 'docs.example.org', pathPrefix: '/guide' })
  h.findActiveSiteJob.mockResolvedValue(null)
  h.countSiteImports.mockResolvedValue(0)
  h.retryFailedSitePages.mockResolvedValue(4)
  h.enqueueKbSyncJob.mockResolvedValue({ id: 91 })
  h.requestSiteDeletion.mockResolvedValue('deleting')
  h.assertImportableUrl.mockImplementation(async (u: string) => u)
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

describe('POST /api/kb/sites/[id]/retry', () => {
  const retry = (id = '9') => retrySite(new NextRequest(`https://app.example.org/api/kb/sites/${id}/retry`, { method: 'POST' }), { params: Promise.resolve({ id }) })

  beforeEach(() => {
    h.requireOrgAccess.mockResolvedValue({ ok: true, role: 'owner', orgId })
  })

  it('puts failed pages back and queues the site again', async () => {
    const response = await retry()
    expect(response.status).toBe(202)
    await expect(response.json()).resolves.toEqual({ jobId: 91, retried: 4 })
    expect(h.retryFailedSitePages).toHaveBeenCalledExactlyOnceWith(orgId, 9)
    expect(h.recordSiteImport).toHaveBeenCalledExactlyOnceWith(orgId, 'docs.example.org/guide', 'retry')
    expect(h.enqueueKbSyncJob).toHaveBeenCalledExactlyOnceWith({ orgId, kind: 'url_site', siteId: 9, pullForward: true })
  })

  it.each(['member', 'viewer'])('refuses a %s', async (role) => {
    h.requireOrgAccess.mockResolvedValue({ ok: true, role, orgId })
    expect((await retry()).status).toBe(403)
    expect(h.retryFailedSitePages).not.toHaveBeenCalled()
  })

  it('refuses a signed-out request', async () => {
    h.requireOrgAccess.mockResolvedValue({ ok: false, error: 'Unauthorized' })
    expect((await retry()).status).toBe(401)
  })

  it.each(['abc', '0', '-1', '99999999999'])('answers 404 for the id %s', async (id) => {
    expect((await retry(id)).status).toBe(404)
    expect(h.getSiteForOrg).not.toHaveBeenCalled()
  })

  it.each([null, { status: 'deleting' }])('answers 404 for a site that is missing or being deleted', async (site) => {
    h.getSiteForOrg.mockResolvedValue(site)
    expect((await retry()).status).toBe(404)
    expect(h.retryFailedSitePages).not.toHaveBeenCalled()
  })

  it('refuses while the site is already importing and changes nothing', async () => {
    h.findActiveSiteJob.mockResolvedValue({ id: 80, status: 'running' })
    const response = await retry()
    expect(response.status).toBe(409)
    expect(h.retryFailedSitePages).not.toHaveBeenCalled()
    expect(h.recordSiteImport).not.toHaveBeenCalled()
  })

  it('refuses the seventh retry in an hour before touching any page', async () => {
    h.rateLimitShared.mockResolvedValue({ ok: false, retryAfterMs: 60_000, count: 7, resetAt: new Date() })
    expect((await retry()).status).toBe(429)
    expect(h.rateLimitShared).toHaveBeenCalledWith(`kb-site-retry:${orgId}`, 6, 3_600_000)
    expect(h.retryFailedSitePages).not.toHaveBeenCalled()
  })

  it('refuses a fourth retry of the same site in a day', async () => {
    h.countSiteImports.mockResolvedValue(3)
    const response = await retry()
    expect(response.status).toBe(429)
    await expect(response.json()).resolves.toEqual({ error: 'This site was retried 3 times today. Try again tomorrow.' })
    expect(h.countSiteImports).toHaveBeenCalledWith(orgId, 'docs.example.org/guide', 'retry', 86_400_000)
    expect(h.retryFailedSitePages).not.toHaveBeenCalled()
  })

  it('refuses when the address is no longer allowed', async () => {
    h.assertImportableUrl.mockRejectedValue(new Error('blocked'))
    expect((await retry()).status).toBe(400)
    expect(h.retryFailedSitePages).not.toHaveBeenCalled()
  })

  it('says so when no page can be retried and records nothing', async () => {
    h.retryFailedSitePages.mockResolvedValue(0)
    const response = await retry()
    expect(response.status).toBe(409)
    expect(h.recordSiteImport).not.toHaveBeenCalled()
    expect(h.enqueueKbSyncJob).not.toHaveBeenCalled()
  })

  it('logs and answers 500 when something throws', async () => {
    h.retryFailedSitePages.mockRejectedValue(new Error('boom'))
    expect((await retry()).status).toBe(500)
    expect(h.logError).toHaveBeenCalledTimes(1)
  })
})

describe('DELETE /api/kb/sites/[id]', () => {
  const remove = (id = '9') => deleteSite(new NextRequest(`https://app.example.org/api/kb/sites/${id}`, { method: 'DELETE' }), { params: Promise.resolve({ id }) })

  beforeEach(() => {
    h.requireOrgAccess.mockResolvedValue({ ok: true, role: 'admin', orgId })
  })

  it('hides the site and answers 202 while the delete runs in the background', async () => {
    const response = await remove()
    expect(response.status).toBe(202)
    await expect(response.json()).resolves.toEqual({ status: 'deleting' })
    expect(h.requestSiteDeletion).toHaveBeenCalledExactlyOnceWith(orgId, 9)
    expect(h.rateLimitShared).toHaveBeenCalledWith(`kb-site-control:${orgId}`, 30, 3_600_000)
  })

  it.each(['member', 'viewer'])('refuses a %s', async (role) => {
    h.requireOrgAccess.mockResolvedValue({ ok: true, role, orgId })
    expect((await remove()).status).toBe(403)
    expect(h.requestSiteDeletion).not.toHaveBeenCalled()
  })

  it('refuses a signed-out request', async () => {
    h.requireOrgAccess.mockResolvedValue({ ok: false, error: 'Unauthorized' })
    expect((await remove()).status).toBe(401)
  })

  it.each(['abc', '0', '-1', '99999999999'])('answers 404 for the id %s', async (id) => {
    expect((await remove(id)).status).toBe(404)
    expect(h.requestSiteDeletion).not.toHaveBeenCalled()
  })

  it('answers 404 when the site is not in this workspace', async () => {
    h.getSiteForOrg.mockResolvedValue(null)
    expect((await remove()).status).toBe(404)
    expect(h.requestSiteDeletion).not.toHaveBeenCalled()
  })

  it('answers 404 when the site disappears before the delete is recorded', async () => {
    h.requestSiteDeletion.mockResolvedValue('not_found')
    expect((await remove()).status).toBe(404)
  })

  it('answers 202 again for a site that is already being deleted', async () => {
    h.getSiteForOrg.mockResolvedValue({ status: 'deleting' })
    expect((await remove()).status).toBe(202)
  })

  it('asks the person to try again when the site is busy', async () => {
    h.requestSiteDeletion.mockResolvedValue('busy')
    const response = await remove()
    expect(response.status).toBe(503)
    expect(response.headers.get('Retry-After')).toBe('5')
  })

  it('answers 429 once the hourly limit is used', async () => {
    h.rateLimitShared.mockResolvedValue({ ok: false, retryAfterMs: 60_000, count: 31, resetAt: new Date() })
    expect((await remove()).status).toBe(429)
    expect(h.requestSiteDeletion).not.toHaveBeenCalled()
  })

  it('logs and answers 500 when something throws', async () => {
    h.requestSiteDeletion.mockRejectedValue(new Error('boom'))
    expect((await remove()).status).toBe(500)
    expect(h.logError).toHaveBeenCalledTimes(1)
  })
})
