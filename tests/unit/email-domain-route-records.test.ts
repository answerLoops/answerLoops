import { beforeEach, describe, expect, it, vi } from 'vitest'

const { getEmailDomain, getDomainRecords } = vi.hoisted(() => ({
  getEmailDomain: vi.fn(),
  getDomainRecords: vi.fn(),
}))

vi.mock('@/lib/auth/org', () => ({ requireOrgAccess: vi.fn(async () => ({ ok: true, orgId: 7 })) }))
vi.mock('@/lib/db/queries/email-domains', () => ({ getEmailDomain }))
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
const sample = [{ purpose: 'verify', type: 'TXT', name: 'k', value: 'v', priority: null }]

beforeEach(() => vi.clearAllMocks())

describe('GET /api/email-domain', () => {
  it('returns null when the org has no domain', async () => {
    getEmailDomain.mockResolvedValue(null)
    expect(await (await GET()).json()).toBeNull()
    expect(getDomainRecords).not.toHaveBeenCalled()
  })

  it('adds the full record list while setup is pending, and never exposes the provider id', async () => {
    getEmailDomain.mockResolvedValue(row())
    getDomainRecords.mockResolvedValue(sample)
    const body = await (await GET()).json()
    expect(getDomainRecords).toHaveBeenCalledWith('dom_1')
    expect(body.records).toEqual(sample)
    expect(body.provider_domain_id).toBeUndefined()
  })

  it('also lists records for a failed domain so the person can see what to fix', async () => {
    getEmailDomain.mockResolvedValue(row({ status: 'failed' }))
    getDomainRecords.mockResolvedValue(sample)
    expect((await (await GET()).json()).records).toEqual(sample)
  })

  it('leaves the records out, instead of failing, when they cannot be read', async () => {
    getEmailDomain.mockResolvedValue(row())
    getDomainRecords.mockResolvedValue(null)
    const response = await GET()
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.domain).toBe('help.acme.com')
    expect('records' in body).toBe(false)
  })

  it('skips the provider lookup once the domain is verified', async () => {
    getEmailDomain.mockResolvedValue(row({ status: 'verified' }))
    const body = await (await GET()).json()
    expect(getDomainRecords).not.toHaveBeenCalled()
    expect('records' in body).toBe(false)
  })
})
