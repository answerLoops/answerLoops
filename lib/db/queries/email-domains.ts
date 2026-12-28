import { and, asc, eq, sql } from 'drizzle-orm'
import { getDb } from '../drizzle'
import { emailDomains } from '../schema'
import type { DomainRecordPair, DomainVerificationStatus } from '@/lib/email/domain'

interface EmailDomain {
  id: number
  org_id: number
  domain: string
  provider: string
  provider_domain_id: string | null
  dkim_record_name: string | null
  dkim_record_value: string | null
  return_path_record_name: string | null
  return_path_record_value: string | null
  receiving_record_name: string | null
  receiving_record_value: string | null
  receiving_record_priority: number | null
  dmarc_suggestion: string | null
  status: DomainVerificationStatus
  last_checked_at: string | null
  verified_at: string | null
  created_at: string
  updated_at: string
}

function toEmailDomain(row: typeof emailDomains.$inferSelect): EmailDomain {
  return {
    id: row.id,
    org_id: row.orgId,
    domain: row.domain,
    provider: row.provider,
    provider_domain_id: row.providerDomainId,
    dkim_record_name: row.dkimRecordName,
    dkim_record_value: row.dkimRecordValue,
    return_path_record_name: row.returnPathRecordName,
    return_path_record_value: row.returnPathRecordValue,
    receiving_record_name: row.receivingRecordName,
    receiving_record_value: row.receivingRecordValue,
    receiving_record_priority: row.receivingRecordPriority,
    dmarc_suggestion: row.dmarcSuggestion,
    status: row.status as DomainVerificationStatus,
    last_checked_at: row.lastCheckedAt,
    verified_at: row.verifiedAt,
    created_at: row.createdAt,
    updated_at: row.updatedAt,
  }
}

/** Most domains one workspace may register. Each one is a domain at the email provider. */
export const MAX_EMAIL_DOMAINS_PER_ORG = 5

/** Every domain the org registered, oldest first. */
export async function listEmailDomains(orgId: number): Promise<EmailDomain[]> {
  const rows = await getDb()
    .select()
    .from(emailDomains)
    .where(eq(emailDomains.orgId, orgId))
    .orderBy(asc(emailDomains.id))
  return rows.map(toEmailDomain)
}

/** One of the org's domains. Scoped by org, so another workspace's id never matches. */
export async function getEmailDomainById(orgId: number, id: number): Promise<EmailDomain | null> {
  const [row] = await getDb()
    .select()
    .from(emailDomains)
    .where(and(eq(emailDomains.orgId, orgId), eq(emailDomains.id, id)))
    .limit(1)
  return row ? toEmailDomain(row) : null
}

export async function getEmailDomainByDomain(domain: string): Promise<EmailDomain | null> {
  const [row] = await getDb().select().from(emailDomains).where(eq(emailDomains.domain, domain.toLowerCase())).limit(1)
  return row ? toEmailDomain(row) : null
}

/**
 * The verified domain replies should be sent from: the one the customer wrote
 * to when it is a verified domain of this org, otherwise the org's oldest
 * verified domain. Null when none is verified.
 */
export async function getSendingDomain(orgId: number, preferredDomain?: string | null): Promise<EmailDomain | null> {
  const verified = (await listEmailDomains(orgId)).filter((d) => d.status === 'verified')
  const wanted = preferredDomain?.trim().toLowerCase()
  return verified.find((d) => d.domain === wanted) ?? verified[0] ?? null
}

export type InsertEmailDomainResult =
  | { ok: true; domain: EmailDomain }
  | { ok: false; reason: 'limit' | 'taken' }

/**
 * Adds a domain to the org. The limit is checked under a lock on the org row,
 * so two requests at once cannot both slip under it, and the
 * unique index on the domain turns a name another workspace already holds
 * into 'taken' rather than an error.
 */
export async function insertEmailDomain(input: {
  orgId: number
  domain: string
  providerDomainId: string
  dkim: DomainRecordPair | null
  returnPath: DomainRecordPair | null
  receiving?: (DomainRecordPair & { priority: number }) | null
  dmarcSuggestion?: string | null
}): Promise<InsertEmailDomainResult> {
  const now = new Date().toISOString()
  try {
    const rows = await getDb().transaction(async (tx) => {
      // Serialise adds for this org: without the lock two requests at once
      // could both count four domains and both insert a fifth and sixth.
      await tx.execute(sql`SELECT id FROM orgs WHERE id = ${input.orgId} FOR UPDATE`)
      const result = await tx.execute(sql`
      INSERT INTO email_domains (
        org_id, domain, provider_domain_id,
        dkim_record_name, dkim_record_value,
        return_path_record_name, return_path_record_value,
        receiving_record_name, receiving_record_value, receiving_record_priority,
        dmarc_suggestion, status, created_at, updated_at
      )
      SELECT
        ${input.orgId}, ${input.domain.toLowerCase()}, ${input.providerDomainId},
        ${input.dkim?.name ?? null}, ${input.dkim?.value ?? null},
        ${input.returnPath?.name ?? null}, ${input.returnPath?.value ?? null},
        ${input.receiving?.name ?? null}, ${input.receiving?.value ?? null}, ${input.receiving?.priority ?? null},
        ${input.dmarcSuggestion ?? null}, 'pending', ${now}, ${now}
      WHERE (SELECT count(*) FROM email_domains WHERE org_id = ${input.orgId}) < ${MAX_EMAIL_DOMAINS_PER_ORG}
      RETURNING id
    `)
      return (Array.isArray(result) ? result : (result as { rows?: unknown[] }).rows ?? []) as { id: number }[]
    })
    if (rows.length === 0) return { ok: false, reason: 'limit' }
    const created = await getEmailDomainById(input.orgId, rows[0].id)
    return created ? { ok: true, domain: created } : { ok: false, reason: 'limit' }
  } catch (err) {
    if (pgErrorCode(err) === '23505') return { ok: false, reason: 'taken' }
    throw err
  }
}

function pgErrorCode(err: unknown): string | undefined {
  if (!err || typeof err !== 'object') return undefined
  const e = err as Record<string, unknown>
  if (typeof e.code === 'string') return e.code
  return pgErrorCode(e.cause)
}

export async function updateEmailDomainStatus(
  orgId: number,
  id: number,
  status: DomainVerificationStatus
): Promise<void> {
  const now = new Date().toISOString()
  await getDb()
    .update(emailDomains)
    .set({
      status,
      lastCheckedAt: now,
      verifiedAt: status === 'verified' ? now : undefined,
      updatedAt: now,
    })
    .where(and(eq(emailDomains.orgId, orgId), eq(emailDomains.id, id)))
}

export async function deleteEmailDomain(orgId: number, id: number): Promise<void> {
  await getDb().delete(emailDomains).where(and(eq(emailDomains.orgId, orgId), eq(emailDomains.id, id)))
}

/** Removes every domain the org registered (used when the email channel is disconnected). */
export async function deleteAllEmailDomains(orgId: number): Promise<void> {
  await getDb().delete(emailDomains).where(eq(emailDomains.orgId, orgId))
}
