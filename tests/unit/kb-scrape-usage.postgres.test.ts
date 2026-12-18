import { randomUUID } from 'node:crypto'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { runMigrations } from '@/lib/db/migrate'
import * as schema from '@/lib/db/schema'
import { hardPurgeOrg } from '@/lib/db/queries/orgs'
import {
  countSiteImports,
  getInstallId,
  recordSiteImport,
  reservePages,
} from '@/lib/db/queries/kb-scrape-usage'
import { createOrGetSite, effectivePageCap, getSiteForOrg } from '@/lib/db/queries/kb-url-sites'
import { assertImportableUrl } from '@/lib/ingest/url-validation'
import { createOwnDatabase, type OwnDatabase } from './helpers/pg-own-database'

const h = vi.hoisted(() => ({ getDb: vi.fn(), orgIsOnAppTrial: vi.fn() }))
vi.mock('@/lib/db/drizzle', () => ({ getDb: h.getDb }))
vi.mock('@/lib/billing/access', () => ({ orgIsOnAppTrial: h.orgIsOnAppTrial }))

const url = process.env.TEST_ACTIVITY_DATABASE_URL
const day = '2026-12-18'
const validate = (address: string) => assertImportableUrl(address, { resolveDns: false })

describe.skipIf(!url)('website import limits on PostgreSQL', () => {
  let own: OwnDatabase
  let first: postgres.Sql
  let second: postgres.Sql
  let orgA: number
  let orgB: number

  beforeAll(async () => {
    own = await createOwnDatabase(url!, `kb_site_usage_${randomUUID().replaceAll('-', '')}`)
    const config = { max: 1, prepare: false, onnotice: () => {}, connection: { lock_timeout: 10_000, statement_timeout: 15_000 } }
    first = postgres(own.url, config)
    second = postgres(own.url, config)
    h.getDb.mockReturnValue(drizzle(first, { schema }))
    await runMigrations()
    const [a, b] = await first<{ id: number }[]>`
      INSERT INTO orgs (name) VALUES ('Website allowance A'), ('Website allowance B') RETURNING id
    `
    orgA = a.id
    orgB = b.id
  }, 120_000)

  beforeEach(async () => {
    vi.unstubAllEnvs()
    vi.stubEnv('DEPLOYMENT_MODE', 'self-hosted')
    h.orgIsOnAppTrial.mockResolvedValue(false)
    h.getDb.mockReset().mockReturnValue(drizzle(first, { schema }))
    await first`DELETE FROM kb_url_sites`
    await first`DELETE FROM kb_scrape_usage`
    await first`DELETE FROM kb_site_import_log`
  })

  afterAll(async () => {
    vi.unstubAllEnvs()
    try {
      await Promise.all([first?.end({ timeout: 5 }), second?.end({ timeout: 5 })])
    } finally {
      await own?.drop()
    }
  })

  function reserve(pool: postgres.Sql, orgId: number, requested: number, org: number | null, platform: number | null) {
    return drizzle(pool, { schema }).transaction((tx) => reservePages(tx, orgId, requested, { org, platform }, day))
  }

  async function create(orgId: number, address: string) {
    const outcome = await createOrGetSite(orgId, await validate(address))
    if ('refused' in outcome) throw new Error(`Could not create a test site: ${outcome.refused}`)
    return outcome
  }

  it('partially grants the remaining workspace allowance and reports exhaustion', async () => {
    expect(await reserve(first, orgA, 90, 100, null)).toMatchObject({ granted: 90 })
    expect(await reserve(first, orgA, 50, 100, null)).toMatchObject({ granted: 10 })
    expect(await reserve(first, orgA, 1, 100, null)).toEqual({ granted: 0, blockedBy: 'org' })
    expect(await first`SELECT org_id, pages FROM kb_scrape_usage WHERE day = ${day} ORDER BY org_id`)
      .toEqual([{ org_id: 0, pages: 100 }, { org_id: orgA, pages: 100 }])
  })

  it('shares the same workspace allowance across concurrent reservations', async () => {
    const grants = await Promise.all([reserve(first, orgA, 60, 100, null), reserve(second, orgA, 60, 100, null)])
    expect(grants.map(({ granted }) => granted).sort((a, b) => a - b)).toEqual([40, 60])
    expect(await reserve(first, orgA, 1, 100, null)).toEqual({ granted: 0, blockedBy: 'org' })
  })

  it('shares one platform allowance across concurrent reservations from different workspaces', async () => {
    const grants = await Promise.all([reserve(first, orgA, 60, 100, 100), reserve(second, orgB, 60, 100, 100)])
    expect(grants.map(({ granted }) => granted).sort((a, b) => a - b)).toEqual([40, 60])
    expect(await reserve(first, orgB, 1, 100, 100)).toEqual({ granted: 0, blockedBy: 'platform' })
    expect(await first`SELECT pages FROM kb_scrape_usage WHERE org_id = 0 AND day = ${day}`)
      .toEqual([{ pages: 100 }])
  })

  it('rolls back the allowance if the caller cannot save its work', async () => {
    const failedWrite = new Error('Could not save the pending work')
    await expect(drizzle(first, { schema }).transaction(async (tx) => {
      expect(await reservePages(tx, orgA, 35, { org: 50, platform: 50 }, day))
        .toMatchObject({ granted: 35 })
      throw failedWrite
    })).rejects.toBe(failedWrite)
    expect(await reserve(second, orgA, 50, 50, 50)).toMatchObject({ granted: 50 })
  })

  it('retains usage and import history when a site is deleted and added again', async () => {
    const address = 'https://docs.example.org/docs'
    const { site } = await create(orgA, address)
    const key = 'docs.example.org/docs'
    await reserve(first, orgA, 10, 30, 60)
    await recordSiteImport(orgA, key, 'import')
    await recordSiteImport(orgA, key, 'retry')
    await first`DELETE FROM kb_url_sites WHERE id = ${site.id}`
    const replacement = await create(orgA, address)
    expect(replacement.site.id).not.toBe(site.id)
    expect(await countSiteImports(orgA, key, 'import', 86_400_000)).toBe(1)
    expect(await countSiteImports(orgA, key, 'retry', 86_400_000)).toBe(1)
    expect(await countSiteImports(orgB, key, 'import', 86_400_000)).toBe(0)
    expect(await reserve(first, orgA, 30, 30, 60)).toMatchObject({ granted: 20 })
    const [install] = await first<{ install_id: string }[]>`SELECT install_id FROM kb_install WHERE id = 1`
    expect(await getInstallId()).toBe(install.install_id)
  })

  it('removes workspace usage and history when the workspace is purged', async () => {
    const [deleted] = await first<{ id: number }[]>`
      INSERT INTO orgs (name) VALUES ('Removed website workspace') RETURNING id
    `
    const host = 'docs.example.org/'
    await reserve(first, deleted.id, 15, 50, 100)
    await reserve(first, orgA, 25, 50, 100)
    await recordSiteImport(deleted.id, host, 'import')
    await recordSiteImport(orgA, host, 'import')
    await hardPurgeOrg(deleted.id)
    expect(await first`SELECT org_id, pages FROM kb_scrape_usage WHERE day = ${day} ORDER BY org_id`)
      .toEqual([{ org_id: 0, pages: 40 }, { org_id: orgA, pages: 25 }])
    expect(await countSiteImports(deleted.id, host, 'import', 86_400_000)).toBe(0)
    expect(await countSiteImports(orgA, host, 'import', 86_400_000)).toBe(1)
  })

  it('returns the same site for its normalized address and keeps lookup workspace scoped', async () => {
    const original = await create(orgA, 'https://www.docs.example.org/docs/')
    const alias = await create(orgA, 'https://DOCS.EXAMPLE.ORG/docs')
    expect(original).toMatchObject({ created: true, site: { host: 'docs.example.org', pathPrefix: '/docs' } })
    expect(alias).toMatchObject({ created: false, site: { id: original.site.id } })
    expect(await getSiteForOrg(orgB, original.site.id)).toBeNull()
    expect(await createOrGetSite(orgA, await validate('https://docs.example.org/docs%2Fpage')))
      .toEqual({ refused: 'invalid_path' })
  })

  it('serializes capacity allocation so simultaneous requests stay within the workspace page cap', async () => {
    const existing = await create(orgA, 'https://one.example.org/')
    await first`UPDATE kb_url_sites SET page_cap = 4800 WHERE id = ${existing.site.id}`
    const addresses = await Promise.all([validate('https://two.example.org/'), validate('https://three.example.org/')])
    h.getDb.mockReturnValueOnce(drizzle(first, { schema })).mockReturnValueOnce(drizzle(second, { schema }))
    const results = await Promise.all(addresses.map((address) => createOrGetSite(orgA, address)))
    const caps = results.flatMap((result) => 'site' in result ? [result.site.pageCap] : [])
    expect(caps.sort((a, b) => a - b)).toEqual([200, 5000])
    expect(await createOrGetSite(orgA, await validate('https://four.example.org/')))
      .toEqual({ refused: 'workspace_pages_full' })
  })

  it('limits active site count independently of how many pages those sites hold', async () => {
    for (let i = 0; i < 10; i++) {
      const { site } = await create(orgA, `https://docs.example.org/site-${i}`)
      await first`UPDATE kb_url_sites SET page_cap = 20 WHERE id = ${site.id}`
    }
    expect(await createOrGetSite(orgA, await validate('https://docs.example.org/another')))
      .toEqual({ refused: 'too_many_sites' })
  })

  it('applies a lowered trial cap to a site already allocated a larger cap', async () => {
    const { site } = await create(orgA, 'https://docs.example.org/')
    vi.stubEnv('DEPLOYMENT_MODE', 'cloud')
    vi.stubEnv('KB_SITE_IMPORT_DAILY_PAGES', '500')
    vi.stubEnv('KB_SITE_IMPORT_TRIAL_PAGES_PER_SITE', '60')
    vi.stubEnv('KB_SITE_IMPORT_TRIAL_DAILY_PAGES', '100')
    vi.stubEnv('KB_SITE_IMPORT_PLATFORM_DAILY_PAGES', '600')
    h.orgIsOnAppTrial.mockResolvedValue(true)
    expect(await effectivePageCap(site)).toBe(60)
    vi.stubEnv('KB_SITE_IMPORT_TRIAL_PAGES_PER_SITE', '20')
    expect(await effectivePageCap(site)).toBe(20)
  })
})
