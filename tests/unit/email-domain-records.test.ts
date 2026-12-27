import { beforeEach, describe, expect, it, vi } from 'vitest'

const { create, get, verify } = vi.hoisted(() => ({ create: vi.fn(), get: vi.fn(), verify: vi.fn() }))

vi.mock('resend', () => ({
  Resend: class {
    domains = { create, get, verify, remove: vi.fn() }
  },
}))
vi.mock('@/lib/mock-mode', () => ({ MOCK_EXTERNALS: false }))
vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }))

import { checkDomainStatus, getDomainRecords, mapDnsRecords, registerDomain } from '../../lib/email/domain'

const providerRecords = [
  { record: 'Receiving', type: 'MX', name: 'help', value: 'inbound.example-mail.net', priority: 10, ttl: 'Auto', status: 'not_started' },
  { record: 'DKIM', type: 'TXT', name: 'resend._domainkey.help', value: 'p=abc', ttl: 'Auto', status: 'not_started' },
  { record: 'SPF', type: 'MX', name: 'send.help', value: 'feedback-smtp.example-mail.com', priority: 10, ttl: 'Auto', status: 'not_started' },
  { record: 'SPF', type: 'TXT', name: 'send.help', value: 'v=spf1 include:example-mail.com ~all', ttl: 'Auto', status: 'not_started' },
  { record: 'SPF', type: 'CNAME', name: 'rsend.help', value: 'bounce.example-mail.net', ttl: 'Auto', status: 'not_started' },
]

beforeEach(() => {
  vi.clearAllMocks()
  process.env.RESEND_API_KEY = '<test-api-key>'
})

describe('mapDnsRecords', () => {
  it('keeps every record, including the ones that share a host, and orders them verify, send, receive', () => {
    const mapped = mapDnsRecords(providerRecords as never)
    expect(mapped.map((r) => `${r.purpose}:${r.type}:${r.name}`)).toEqual([
      'verify:TXT:resend._domainkey.help',
      'send:MX:send.help',
      'send:TXT:send.help',
      'send:CNAME:rsend.help',
      'receive:MX:help',
    ])
  })

  it('carries a priority only on MX records, defaulting to 10 when the service omits it', () => {
    const mapped = mapDnsRecords([
      { record: 'SPF', type: 'MX', name: 'send.help', value: 'x' },
      { record: 'DKIM', type: 'TXT', name: 'k', value: 'y', priority: 5 },
    ])
    expect(mapped.find((r) => r.type === 'MX')?.priority).toBe(10)
    expect(mapped.find((r) => r.type === 'TXT')?.priority).toBeNull()
  })
})

describe('getDomainRecords', () => {
  it('returns the mapped list for a registered domain', async () => {
    get.mockResolvedValue({ data: { records: providerRecords }, error: null })
    const records = await getDomainRecords('dom_1')
    expect(get).toHaveBeenCalledWith('dom_1')
    expect(records).toHaveLength(5)
  })

  it('returns null, not an empty list, when the lookup fails so callers can fall back', async () => {
    get.mockResolvedValue({ data: null, error: { name: 'application_error', message: 'boom', statusCode: 500 } })
    expect(await getDomainRecords('dom_1')).toBeNull()
  })

  it('returns null without a lookup when the email service is not configured', async () => {
    delete process.env.RESEND_API_KEY
    expect(await getDomainRecords('dom_1')).toBeNull()
    expect(get).not.toHaveBeenCalled()
  })
})

describe('registerDomain error messages', () => {
  async function failWith(error: unknown) {
    create.mockResolvedValue({ data: null, error })
    return registerDomain('acme.com')
  }

  it('suggests a subdomain when the service refuses the domain', async () => {
    for (const statusCode of [400, 403, 422]) {
      const result = await failWith({ name: 'validation_error', message: 'nope', statusCode })
      expect(result).toEqual({ error: expect.stringMatching(/subdomain such as help\.yourcompany\.com/i) })
    }
  })

  it('keeps the try-again-later message for outages and rate limits, where retrying can work', async () => {
    for (const statusCode of [429, 500, 503]) {
      const result = await failWith({ name: 'application_error', message: 'down', statusCode })
      expect(result).toEqual({ error: expect.stringMatching(/temporarily unavailable/i) })
    }
  })

  it('still explains an already-registered domain', async () => {
    const result = await failWith({ name: 'validation_error', message: 'acme.com has been registered already', statusCode: 403 })
    expect(result).toEqual({ error: expect.stringMatching(/already registered/i) })
  })

  it('never names the delivery vendor to the customer', async () => {
    for (const statusCode of [403, 500]) {
      const result = (await failWith({ name: 'x', message: 'Resend refused', statusCode })) as { error: string }
      expect(result.error).not.toMatch(/resend/i)
    }
  })
})

describe('record status', () => {
  it('reports each record as found, not matching or still pending', () => {
    const mapped = mapDnsRecords([
      { record: 'DKIM', type: 'TXT', name: 'a', value: 'x', status: 'verified' },
      { record: 'SPF', type: 'MX', name: 'b', value: 'y', status: 'failed' },
      { record: 'SPF', type: 'TXT', name: 'c', value: 'z', status: 'not_started' },
      { record: 'Receiving', type: 'MX', name: 'd', value: 'w', status: 'temporary_failure' },
    ])
    expect(mapped.map((r) => r.status)).toEqual(['verified', 'failed', 'pending', 'pending'])
  })
})

describe('checkDomainStatus', () => {
  it('asks the email service to look up the DNS again before reading the result', async () => {
    verify.mockResolvedValue({ data: { id: 'dom_1' }, error: null })
    get.mockResolvedValue({ data: { status: 'verified' }, error: null })

    const result = await checkDomainStatus('dom_1')

    expect(verify).toHaveBeenCalledWith('dom_1')
    expect(verify.mock.invocationCallOrder[0]).toBeLessThan(get.mock.invocationCallOrder[0])
    expect(result).toEqual({ status: 'verified' })
  })

  it('still reads the status when the re-check request itself fails', async () => {
    verify.mockResolvedValue({ data: null, error: { name: 'application_error', message: 'busy', statusCode: 429 } })
    get.mockResolvedValue({ data: { status: 'not_started' }, error: null })

    expect(await checkDomainStatus('dom_1')).toEqual({ status: 'pending' })
  })
})
