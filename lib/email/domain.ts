import { Resend } from 'resend'
import { MOCK_EXTERNALS } from '@/lib/mock-mode'
import { logger } from '@/lib/logger'

const MOD = 'email/domain'

function client() {
  return new Resend(process.env.RESEND_API_KEY)
}

export interface DomainRecordPair {
  name: string
  value: string
}

interface RegisteredDomain {
  providerDomainId: string
  dkim: DomainRecordPair | null
  returnPath: DomainRecordPair | null
  receiving: (DomainRecordPair & { priority: number }) | null
}

export type DomainVerificationStatus = 'pending' | 'verified' | 'failed'

/**
 * One DNS record the customer must add, exactly as the email provider lists
 * it. A domain needs several, of different types (TXT, MX, CNAME), and some
 * share a host name, so the setup panel shows each one with its type and, for
 * MX records, its priority. The three legacy fields stored on the domain row
 * only hold one record per purpose, which left a domain unable to verify.
 */
export interface DnsRecord {
  purpose: 'verify' | 'send' | 'receive'
  type: string
  name: string
  value: string
  priority: number | null
  // Whether the provider has found this record in DNS yet. Anything it has
  // not confirmed (not started, pending, temporary failure) reads as pending.
  status: 'verified' | 'pending' | 'failed'
}

const PURPOSE_ORDER: Record<DnsRecord['purpose'], number> = { verify: 0, send: 1, receive: 2 }

export function mapDnsRecords(
  records: { record: string; type?: string; name: string; value: string; priority?: number; status?: string }[]
): DnsRecord[] {
  return records
    .map((r): DnsRecord => ({
      purpose: r.record === 'DKIM' ? 'verify' : r.record === 'Receiving' ? 'receive' : 'send',
      type: r.type ?? 'TXT',
      name: r.name,
      value: r.value,
      priority: r.type === 'MX' ? (r.priority ?? 10) : null,
      status: r.status === 'verified' ? 'verified' : r.status === 'failed' ? 'failed' : 'pending',
    }))
    // Array.prototype.sort is stable, so records keep the provider's order
    // within a purpose.
    .sort((a, b) => PURPOSE_ORDER[a.purpose] - PURPOSE_ORDER[b.purpose])
}

/**
 * The full, current record list for a registered domain, or null when it cannot
 * be read (no credentials, provider error). Callers fall back to the records
 * stored at registration, so a provider outage never blanks the setup panel.
 */
export async function getDomainRecords(providerDomainId: string): Promise<DnsRecord[] | null> {
  if (MOCK_EXTERNALS || !process.env.RESEND_API_KEY) return null
  const { data, error } = await client().domains.get(providerDomainId)
  if (error || !data) {
    logger.error('Resend domain record lookup failed', { module: MOD, providerDomainId, error })
    return null
  }
  return mapDnsRecords(data.records ?? [])
}

// Resend's Domains API has no record literally named "return path" — its
// SPF record is what functions as the bounce/return-path record in Resend's
// own DNS scheme, so we surface the SPF record under our returnPath field.
function extractRecords(records: { record: string; name: string; value: string }[]): {
  dkim: DomainRecordPair | null
  returnPath: DomainRecordPair | null
  receiving: (DomainRecordPair & { priority: number }) | null
} {
  const dkimRecord = records.find((r) => r.record === 'DKIM')
  const spfRecord = records.find((r) => r.record === 'SPF')
  const receivingRecord = records.find((r) => r.record === 'Receiving') as
    | { name: string; value: string; priority?: number }
    | undefined
  return {
    dkim: dkimRecord ? { name: dkimRecord.name, value: dkimRecord.value } : null,
    returnPath: spfRecord ? { name: spfRecord.name, value: spfRecord.value } : null,
    receiving: receivingRecord
      ? { name: receivingRecord.name, value: receivingRecord.value, priority: receivingRecord.priority ?? 10 }
      : null,
  }
}

// Resend's DomainStatus has more granularity than we expose in the UI —
// collapse not_started/partially_* down to 'pending' since neither means
// the domain is usable yet.
function collapseStatus(status: string): DomainVerificationStatus {
  if (status === 'verified') return 'verified'
  if (status === 'failed') return 'failed'
  return 'pending'
}

const GENERIC_DOMAIN_ERROR = 'Domain verification is temporarily unavailable. Please try again later.'

function registrationError(error: unknown): string {
  const message = error && typeof error === 'object' && 'message' in error
    ? String((error as { message?: unknown }).message ?? '')
    : ''
  const statusCode = error && typeof error === 'object' && 'statusCode' in error
    ? Number((error as { statusCode?: unknown }).statusCode)
    : NaN

  if (message.toLowerCase().includes('registered already')) {
    return 'This domain is already registered with the email provider. Use a different domain or contact support if it belongs to your account.'
  }

  // The provider answered and refused this domain (as opposed to being down or
  // rate limited), so retrying the same value will not help. A support
  // subdomain is the setup that is accepted for the common case.
  if (statusCode === 400 || statusCode === 403 || statusCode === 422) {
    return "We couldn't add this domain. Try a support subdomain such as help.yourcompany.com, or contact support if it keeps happening."
  }

  return GENERIC_DOMAIN_ERROR
}

export async function registerDomain(domain: string): Promise<RegisteredDomain | { error: string }> {
  if (MOCK_EXTERNALS || !process.env.RESEND_API_KEY) {
    logger.error('Resend domain registration unavailable — platform email credentials are not configured', {
      module: MOD,
      domain,
    })
    return { error: 'Domain verification is temporarily unavailable. Please try again later.' }
  }

  const { data, error } = await client().domains.create({
    name: domain,
    capabilities: { sending: 'enabled', receiving: 'enabled' },
  })
  if (error || !data) {
    const errorMessage = registrationError(error)
    logger.error('Resend domain registration failed', {
      module: MOD,
      domain,
      error: error && typeof error === 'object'
        ? {
            name: 'name' in error ? error.name : undefined,
            message: 'message' in error ? error.message : undefined,
            statusCode: 'statusCode' in error ? error.statusCode : undefined,
          }
        : error,
    })
    return { error: errorMessage }
  }

  const { dkim, returnPath, receiving } = extractRecords(data.records ?? [])
  return { providerDomainId: data.id, dkim, returnPath, receiving }
}

export async function checkDomainStatus(
  providerDomainId: string
): Promise<{ status: DomainVerificationStatus; error?: string }> {
  if (MOCK_EXTERNALS || !process.env.RESEND_API_KEY) {
    logger.error('Resend domain status check unavailable — platform email credentials are not configured', {
      module: MOD,
      providerDomainId,
    })
    return { status: 'pending', error: 'Domain verification is temporarily unavailable. Please try again later.' }
  }

  // Reading the domain only returns the last result. Asking for a
  // verification first makes the provider look up the customer's DNS now,
  // instead of whenever its own schedule next runs.
  const verifyResult = await client().domains.verify(providerDomainId)
  if (verifyResult.error) {
    logger.warn('Resend domain verification request failed', { module: MOD, providerDomainId, error: verifyResult.error })
  }

  const { data, error } = await client().domains.get(providerDomainId)
  if (error || !data) {
    logger.error('Resend domain status check failed', { module: MOD, providerDomainId, error })
    return { status: 'pending', error: 'Domain verification is temporarily unavailable. Please try again later.' }
  }

  return { status: collapseStatus(data.status) }
}

export async function removeDomain(providerDomainId: string): Promise<void> {
  if (MOCK_EXTERNALS || !process.env.RESEND_API_KEY) return

  const { error } = await client().domains.remove(providerDomainId)
  if (error) {
    logger.error('Resend domain removal failed', { module: MOD, providerDomainId, error })
  }
}
