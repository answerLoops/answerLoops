import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  requireOrgAccess: vi.fn(),
  assertImportableUrl: vi.fn(),
  createOrGetSite: vi.fn(),
  discardEmptySite: vi.fn(),
  enqueue: vi.fn(),
  findActiveSiteJob: vi.fn(),
  rateLimitShared: vi.fn(),
  countSiteImports: vi.fn(),
  recordSiteImport: vi.fn(),
  readBudgets: vi.fn(),
  ingestValidatedUrl: vi.fn(),
  getSiteForOrg: vi.fn(),
}))

vi.mock('@/lib/auth/org', () => ({ requireOrgAccess: h.requireOrgAccess }))
vi.mock('@/lib/ingest/url-validation', () => ({
  assertImportableUrl: h.assertImportableUrl,
  UrlValidationError: class UrlValidationError extends Error {},
}))
vi.mock('@/lib/db/queries/kb-url-sites', () => ({
  createOrGetSite: h.createOrGetSite,
  discardEmptySite: h.discardEmptySite,
  getSiteForOrg: h.getSiteForOrg,
}))
vi.mock('@/lib/db/queries/kb-sync-jobs', () => ({
  enqueueKbSyncJob: h.enqueue,
  findActiveSiteJob: h.findActiveSiteJob,
}))
vi.mock('@/lib/db/queries/kb-scrape-usage', () => ({
  countSiteImports: h.countSiteImports,
  recordSiteImport: h.recordSiteImport,
}))
vi.mock('@/lib/ratelimit', () => ({ rateLimitShared: h.rateLimitShared }))
vi.mock('@/lib/kb/site-limits', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/kb/site-limits')>()),
  readSiteImportBudgets: h.readBudgets,
}))
vi.mock('@/lib/ingest/url', () => ({
  ingestValidatedUrl: h.ingestValidatedUrl,
  IngestLimitError: class IngestLimitError extends Error {},
}))
vi.mock('@/lib/mock-mode', () => ({ MOCK_EXTERNALS: true }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

import { ingestUrlAction } from '@/lib/actions/ingest-url'

const form = (url: string, mode: 'page' | 'site' = 'site') => {
  const fd = new FormData()
  fd.set('url', url)
  fd.set('mode', mode)
  return fd
}
const site = { id: 7, orgId: 3, host: 'docs.example.com', pathPrefix: '/docs', rootUrl: 'https://docs.example.com/docs', status: 'active' }

describe('starting a website import from the form', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    h.requireOrgAccess.mockResolvedValue({ ok: true, orgId: 3, role: 'owner' })
    h.readBudgets.mockReturnValue({ ok: true, budgets: {} })
    h.assertImportableUrl.mockImplementation(async (u: string) => u)
    h.createOrGetSite.mockResolvedValue({ site, created: true })
    h.findActiveSiteJob.mockResolvedValue(null)
    h.rateLimitShared.mockResolvedValue({ ok: true, retryAfterMs: 0 })
    h.countSiteImports.mockResolvedValue(0)
    h.enqueue.mockResolvedValue({ id: 11, status: 'queued', created: true })
  })

  it('queues a background job and returns at once without reading any page', async () => {
    const result = await ingestUrlAction({}, form('https://docs.example.com/docs'))
    expect(result).toEqual({ queued: true, jobId: 11, siteId: 7 })
    expect(h.enqueue).toHaveBeenCalledWith({ orgId: 3, kind: 'url_site', siteId: 7, pullForward: true })
    expect(h.ingestValidatedUrl).not.toHaveBeenCalled()
    expect(h.recordSiteImport).toHaveBeenCalledWith(3, 'docs.example.com/docs', 'import')
  })

  it('refuses when the website import settings are missing', async () => {
    h.readBudgets.mockReturnValue({ ok: false, missing: ['KB_SITE_IMPORT_DAILY_PAGES'] })
    const result = await ingestUrlAction({}, form('https://docs.example.com/docs'))
    expect(result).toEqual({ error: 'Website import is not configured.' })
    expect(h.createOrGetSite).not.toHaveBeenCalled()
    expect(h.enqueue).not.toHaveBeenCalled()
  })

  it('returns the job already running for the site and charges no start', async () => {
    h.createOrGetSite.mockResolvedValue({ site, created: false })
    h.findActiveSiteJob.mockResolvedValue({ id: 5, status: 'running' })
    h.enqueue.mockResolvedValue({ id: 5, status: 'running', created: false })
    const result = await ingestUrlAction({}, form('https://docs.example.com/docs'))
    expect(result).toEqual({ queued: true, jobId: 5, siteId: 7 })
    expect(h.rateLimitShared).not.toHaveBeenCalled()
    expect(h.recordSiteImport).not.toHaveBeenCalled()
    expect(h.enqueue).toHaveBeenCalledWith(expect.objectContaining({ pullForward: true }))
  })

  it('refuses the sixth start in an hour and the twenty-first in a day', async () => {
    h.rateLimitShared.mockResolvedValueOnce({ ok: false, retryAfterMs: 20 * 60_000 })
    const hourly = await ingestUrlAction({}, form('https://docs.example.com/docs'))
    expect(hourly.error).toMatch(/try again in 20 minutes/i)
    expect(h.rateLimitShared).toHaveBeenCalledWith('kb-site-start:h:3', 5, 3_600_000)

    h.rateLimitShared.mockReset()
    h.rateLimitShared.mockResolvedValueOnce({ ok: true, retryAfterMs: 0 }).mockResolvedValueOnce({ ok: false, retryAfterMs: 3 * 3_600_000 })
    const daily = await ingestUrlAction({}, form('https://docs.example.com/docs'))
    expect(daily.error).toMatch(/try again in 3 hours/i)
    expect(h.rateLimitShared).toHaveBeenCalledWith('kb-site-start:d:3', 20, 86_400_000)
    expect(h.enqueue).not.toHaveBeenCalled()
  })

  it('removes a site it just created when the start is refused', async () => {
    h.rateLimitShared.mockResolvedValue({ ok: false, retryAfterMs: 60_000 })
    await ingestUrlAction({}, form('https://docs.example.com/docs'))
    expect(h.discardEmptySite).toHaveBeenCalledWith(3, 7)
  })

  it('refuses a fourth full import of the same site within a day, even for a site added again', async () => {
    h.countSiteImports.mockResolvedValue(3)
    const result = await ingestUrlAction({}, form('https://docs.example.com/docs'))
    expect(result).toEqual({ error: 'This site was imported 3 times today. Try again tomorrow.' })
    expect(h.countSiteImports).toHaveBeenCalledWith(3, 'docs.example.com/docs', 'import', 86_400_000)
    expect(h.enqueue).not.toHaveBeenCalled()
  })

  it('explains each way the workspace can be full or the address unusable', async () => {
    h.createOrGetSite.mockResolvedValue({ refused: 'too_many_sites' })
    expect(await ingestUrlAction({}, form('https://a.example.com/'))).toEqual({
      error: 'You can import up to 10 websites per workspace. Delete one to add another.',
    })
    h.createOrGetSite.mockResolvedValue({ refused: 'workspace_pages_full' })
    expect(await ingestUrlAction({}, form('https://a.example.com/'))).toEqual({
      error: 'This workspace has reached its limit of 10,000 website pages. Delete a site to make room.',
    })
    h.createOrGetSite.mockResolvedValue({ refused: 'invalid_path' })
    expect((await ingestUrlAction({}, form('https://a.example.com/'))).error).toMatch(/address/i)
  })

  it('does not queue anything when the person cannot manage the knowledge base', async () => {
    h.requireOrgAccess.mockResolvedValue({ ok: false, error: 'Forbidden' })
    expect(await ingestUrlAction({}, form('https://docs.example.com/docs'))).toEqual({ error: 'Forbidden' })
    expect(h.enqueue).not.toHaveBeenCalled()
  })

  it('still imports a single page directly', async () => {
    h.ingestValidatedUrl.mockResolvedValue({ created: 2, skipped: false, duplicates: 0 })
    h.rateLimitShared.mockResolvedValue({ ok: true, retryAfterMs: 0 })
    const result = await ingestUrlAction({}, form('https://docs.example.com/x', 'page'))
    expect(result).toMatchObject({ created: 2 })
    expect(h.enqueue).not.toHaveBeenCalled()
  })
})
