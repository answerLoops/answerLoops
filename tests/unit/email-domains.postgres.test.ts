import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

// The rules that keep support domains safe live in the database: a workspace
// may hold several, never more than the limit even when adds race, and no
// domain can ever belong to two workspaces. Run against a real PostgreSQL
// schema that is upgraded the same way production is: the old one-per-org
// table first, then the migration.

const state = vi.hoisted(() => ({ getDb: vi.fn() }))
vi.mock('@/lib/db/drizzle', () => ({ getDb: state.getDb }))

const url = process.env.TEST_ACTIVITY_DATABASE_URL
const schemaName = `email_domains_${randomUUID().replaceAll('-', '')}`

const run = async (client: postgres.Sql, sqlText: string) => {
  for (const stmt of sqlText.split('--> statement-breakpoint')) {
    if (stmt.trim()) await client.unsafe(stmt)
  }
}

describe.skipIf(!url)('support domains on PostgreSQL', () => {
  let admin: postgres.Sql
  let client: postgres.Sql
  const orgA = 1
  const orgB = 2

  const input = (orgId: number, domain: string) => ({
    orgId,
    domain,
    providerDomainId: `prov_${domain}`,
    dkim: null,
    returnPath: null,
    receiving: null,
  })

  beforeAll(async () => {
    admin = postgres(url!, { max: 1, onnotice: () => {} })
    await admin.unsafe(`CREATE SCHEMA ${schemaName}`)
    client = postgres(url!, {
      max: 10,
      prepare: false,
      onnotice: () => {},
      connection: { search_path: `${schemaName},pg_catalog`, application_name: schemaName },
    })
    state.getDb.mockReturnValue(drizzle(client))

    await client.unsafe(`CREATE TABLE orgs (id serial primary key, name text)`)
    await client.unsafe(`INSERT INTO orgs (name) VALUES ('a'), ('b')`)
    // The table as it was before this change, then the migration.
    await client.unsafe(`CREATE TABLE integrations (id serial primary key)`)
    await run(client, fs.readFileSync('drizzle/0031_email_domains.sql', 'utf8'))
    await run(client, fs.readFileSync('drizzle/0035_email_domain_receiving.sql', 'utf8'))
    await run(client, fs.readFileSync('drizzle/0124_email_multiple_domains.sql', 'utf8'))
  })

  afterAll(async () => {
    try {
      await admin?.unsafe(`DROP SCHEMA IF EXISTS ${schemaName} CASCADE`)
    } finally {
      await client?.end({ timeout: 1 })
      await admin?.end({ timeout: 1 })
    }
  })

  it('lets one workspace hold several domains, oldest first', async () => {
    const q = await import('@/lib/db/queries/email-domains')
    expect((await q.insertEmailDomain(input(orgA, 'one.a.test'))).ok).toBe(true)
    expect((await q.insertEmailDomain(input(orgA, 'two.a.test'))).ok).toBe(true)
    const list = await q.listEmailDomains(orgA)
    expect(list.map((d) => d.domain)).toEqual(['one.a.test', 'two.a.test'])
  })

  it('never lets a second workspace take a domain that is already held', async () => {
    const q = await import('@/lib/db/queries/email-domains')
    const result = await q.insertEmailDomain(input(orgB, 'one.a.test'))
    expect(result).toEqual({ ok: false, reason: 'taken' })
    expect(await q.listEmailDomains(orgB)).toEqual([])
  })

  it('stops at the limit', async () => {
    const q = await import('@/lib/db/queries/email-domains')
    const limit = q.MAX_EMAIL_DOMAINS_PER_ORG
    for (let i = (await q.listEmailDomains(orgA)).length; i < limit; i++) {
      expect((await q.insertEmailDomain(input(orgA, `fill${i}.a.test`))).ok).toBe(true)
    }
    expect(await q.insertEmailDomain(input(orgA, 'over.a.test'))).toEqual({ ok: false, reason: 'limit' })
    expect((await q.listEmailDomains(orgA)).length).toBe(limit)
  })

  it('holds the limit when several adds arrive at the same moment', async () => {
    const q = await import('@/lib/db/queries/email-domains')
    const limit = q.MAX_EMAIL_DOMAINS_PER_ORG
    const results = await Promise.all(
      Array.from({ length: limit + 3 }, (_, i) => q.insertEmailDomain(input(orgB, `race${i}.b.test`)))
    )
    expect(results.filter((r) => r.ok)).toHaveLength(limit)
    expect((await q.listEmailDomains(orgB)).length).toBe(limit)
  })

  it('only reads, updates and deletes a domain through its own workspace', async () => {
    const q = await import('@/lib/db/queries/email-domains')
    const [first] = await q.listEmailDomains(orgA)

    expect(await q.getEmailDomainById(orgB, first.id)).toBeNull()
    await q.updateEmailDomainStatus(orgB, first.id, 'verified')
    expect((await q.getEmailDomainById(orgA, first.id))?.status).toBe('pending')
    await q.deleteEmailDomain(orgB, first.id)
    expect(await q.getEmailDomainById(orgA, first.id)).not.toBeNull()

    await q.updateEmailDomainStatus(orgA, first.id, 'verified')
    expect((await q.getEmailDomainById(orgA, first.id))?.status).toBe('verified')
  })

  it('prefers the domain the customer wrote to, then the oldest verified one, and ignores unverified domains', async () => {
    const q = await import('@/lib/db/queries/email-domains')
    const list = await q.listEmailDomains(orgA)
    const [first, second] = list
    // The second is still pending, so even when the customer wrote to it the reply
    // comes from the verified first domain.
    expect((await q.getSendingDomain(orgA, second.domain))?.domain).toBe(first.domain)
    await q.updateEmailDomainStatus(orgA, second.id, 'verified')

    expect((await q.getSendingDomain(orgA, second.domain))?.domain).toBe(second.domain)
    expect((await q.getSendingDomain(orgA, 'other.test'))?.domain).toBe(first.domain)
    expect((await q.getSendingDomain(orgA, null))?.domain).toBe(first.domain)
    expect(await q.getSendingDomain(orgB, first.domain)).toBeNull()
  })

  it('removes every domain of a workspace without touching another', async () => {
    const q = await import('@/lib/db/queries/email-domains')
    await q.deleteAllEmailDomains(orgA)
    expect(await q.listEmailDomains(orgA)).toEqual([])
    expect((await q.listEmailDomains(orgB)).length).toBeGreaterThan(0)
  })
})
