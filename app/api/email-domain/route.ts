import { requireOrgAccess } from '@/lib/auth/org'
import { listEmailDomains } from '@/lib/db/queries/email-domains'
import { getDomainRecords } from '@/lib/email/domain'
import { logger } from '@/lib/logger'

export const dynamic = 'force-dynamic'

const MOD = 'api/email-domain'

export async function GET() {
  const access = await requireOrgAccess()
  if (!access.ok) return new Response(access.error, { status: 401 })

  const orgId = access.orgId

  try {
    const rows = await listEmailDomains(orgId)

    // Strip the internal provider id from the client-facing response — not a
    // secret, but not needed by the UI either. While setup is pending, include
    // every DNS record the domain needs. The three columns stored at
    // registration hold one record per purpose, which is not enough for the
    // domain to verify. A lookup failure leaves the field out and the UI falls
    // back to the stored records.
    const domains = await Promise.all(
      rows.map(async ({ provider_domain_id: providerDomainId, ...safe }) => {
        if (safe.status !== 'verified' && providerDomainId) {
          const records = await getDomainRecords(providerDomainId)
          if (records) return { ...safe, records }
        }
        return safe
      })
    )
    return Response.json(domains)
  } catch (err) {
    logger.error('failed to load email domain', { module: MOD, orgId, error: err })
    return Response.json({ error: 'Internal server error' }, { status: 500 })
  }
}
