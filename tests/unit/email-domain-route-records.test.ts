import { beforeEach, describe, expect, it, vi } from 'vitest'

const { listEmailDomains, getDomainRecords, requireOrgAccess } = vi.hoisted(() => ({
  listEmailDomains: vi.fn(),
  getDomainRecords: vi.fn(),
  requireOrgAccess: vi.fn(),
}))

vi.mock('@/lib/auth/org', () => ({ requireOrgAccess }))
vi.mock('@/lib/db/queries/email-domains', () => ({ listEmailDomains }))
vi.mock('@/lib/email/domain', () => ({ getDomainRecords }))
vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }))

import { GET } from '../../app/api/email-domain/route'

const row = (over: Record<string, unknown> = {}) => ({
  id: 1,
  org_id: 7,
  domain: 'help.acme.com',
  provider_domain_id: 'dom_1',
  status: 'pending',
  ...over,
})
const sample = [{ purpose: 'verify', type: 'TXT', name: 'k', value: 'v', priority: null, status: 'pending' }]

beforeEach(() => {
  vi.clearAllMocks()
  requireOrgAccess.mockResolvedValue({ ok: true, orgId: 7 })
})

describe('GET /api/email-domain', () => {
  it('rejects a caller without workspace access', async () => {
    requireOrgAccess.mockResolvedValue({ ok: false, error: 'Unauthorized' })
    expect((await GET()).status).toBe(401)
    expect(listEmailDomains).not.toHaveBeenCalled()
  })

  it('lists only the signed-in workspace\'s domains', async () => {
    listEmailDomains.mockResolvedValue([])
    expect(await (await GET()).json()).toEqual([])
    expect(listEmailDomains).toHaveBeenCalledWith(7)
  })

  it('adds the full record list while setup is pending, and never exposes the provider id', async () => {
    listEmailDomains.mockResolvedValue([row()])
    getDomainRecords.mockResolvedValue(sample)
    const [body] = await (await GET()).json()
    expect(getDomainRecords).toHaveBeenCalledWith('dom_1')
    expect(body.records).toEqual(sample)
    expect(body.provider_domain_id).toBeUndefined()
  })

  it('returns every domain, looking up records only for the ones not yet verified', async () => {
    listEmailDomains.mockResolvedValue([
      row({ id: 1, domain: 'help.acme.com', status: 'verified', provider_domain_id: 'dom_1' }),
      row({ id: 2, domain: 'community.acme.com', status: 'pending', provider_domain_id: 'dom_2' }),
    ])
    getDomainRecords.mockResolvedValue(sample)
    const body = await (await GET()).json()
    expect(body.map((d: { domain: string }) => d.domain)).toEqual(['help.acme.com', 'community.acme.com'])
    expect(getDomainRecords).toHaveBeenCalledTimes(1)
    expect(getDomainRecords).toHaveBeenCalledWith('dom_2')
    expect(body.every((d: Record<string, unknown>) => d.provider_domain_id === undefined)).toBe(true)
  })

  it('also lists records for a failed domain so the person can see what to fix', async () => {
    listEmailDomains.mockResolvedValue([row({ status: 'failed' })])
    getDomainRecords.mockResolvedValue(sample)
    expect((await (await GET()).json())[0].records).toEqual(sample)
  })

  it('leaves the records out, instead of failing, when they cannot be read', async () => {
    listEmailDomains.mockResolvedValue([row()])
    getDomainRecords.mockResolvedValue(null)
    const response = await GET()
    expect(response.status).toBe(200)
    const [body] = await response.json()
    expect(body.domain).toBe('help.acme.com')
    expect('records' in body).toBe(false)
  })

  it('skips the provider lookup once the domain is verified', async () => {
    listEmailDomains.mockResolvedValue([row({ status: 'verified' })])
    const [body] = await (await GET()).json()
    expect(getDomainRecords).not.toHaveBeenCalled()
    expect('records' in body).toBe(false)
  })
})
