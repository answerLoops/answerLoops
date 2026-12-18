import { and, eq, ne, sql } from 'drizzle-orm'
import { getDb } from '@/lib/db/drizzle'
import { kbUrlSites } from '@/lib/db/schema'
import { canonicalHost, MAX_URL_CHARS, normalizePathPrefix } from '@/lib/ingest/site/scope'
import { parseImportUrl, type ValidatedImportUrl } from '@/lib/ingest/url-validation'
import { MAX_SITE_PAGES_PER_WORKSPACE, MAX_SITES_PER_WORKSPACE, sitePageCapForOrg } from '@/lib/kb/site-limits'
import type { Tx } from './kb-sources'

export type KbUrlSite = typeof kbUrlSites.$inferSelect
type Executor = Pick<Tx, 'select'>
const SITE_PAGE_BUDGET_LOCK = 0x6b62_7370

export async function getSiteForOrg(orgId: number, siteId: number): Promise<KbUrlSite | null> {
  const [site] = await getDb().select().from(kbUrlSites)
    .where(and(eq(kbUrlSites.orgId, orgId), eq(kbUrlSites.id, siteId)))
  return site ?? null
}

async function siteAllocation(db: Executor, orgId: number, excluding: number | null) {
  const [row] = await db
    .select({
      count: sql<number>`count(*)::int`,
      pages: sql<number>`coalesce(sum(${kbUrlSites.pageCap}), 0)::int`,
    })
    .from(kbUrlSites)
    .where(and(
      eq(kbUrlSites.orgId, orgId),
      eq(kbUrlSites.status, 'active'),
      excluding === null ? undefined : ne(kbUrlSites.id, excluding),
    ))
  return row ?? { count: 0, pages: 0 }
}

export async function pageCapRoomForSite(db: Executor, orgId: number, siteId: number | null, sitePageCap: number): Promise<number> {
  const { pages } = await siteAllocation(db, orgId, siteId)
  return Math.max(0, Math.min(sitePageCap, MAX_SITE_PAGES_PER_WORKSPACE - pages))
}

export async function effectivePageCap(site: KbUrlSite): Promise<number> {
  const limit = await sitePageCapForOrg(site.orgId)
  return pageCapRoomForSite(getDb(), site.orgId, site.id, Math.min(site.pageCap, limit))
}

type CreateSiteResult =
  | { site: KbUrlSite; created: boolean }
  | { refused: 'too_many_sites' | 'workspace_pages_full' | 'invalid_path' }

export async function createOrGetSite(orgId: number, rootUrl: ValidatedImportUrl): Promise<CreateSiteResult> {
  if (rootUrl.length > MAX_URL_CHARS) return { refused: 'invalid_path' }
  const { host: parsedHost, url } = parseImportUrl(rootUrl)
  const pathPrefix = normalizePathPrefix(url.pathname)
  if (pathPrefix === null) return { refused: 'invalid_path' }
  // Site identity and the running-job host slot use the same host for aliases.
  const host = canonicalHost(parsedHost).replace(/^www\./, '')
  const limit = await sitePageCapForOrg(orgId)

  return getDb().transaction(async (tx): Promise<CreateSiteResult> => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${SITE_PAGE_BUDGET_LOCK}::int, ${orgId}::int)`)
    const [existing] = await tx.select().from(kbUrlSites).where(and(
      eq(kbUrlSites.orgId, orgId),
      eq(kbUrlSites.host, host),
      eq(kbUrlSites.pathPrefix, pathPrefix),
    ))
    if (existing) return { site: existing, created: false }

    const { count, pages } = await siteAllocation(tx, orgId, null)
    if (count >= MAX_SITES_PER_WORKSPACE) return { refused: 'too_many_sites' }
    const pageCap = Math.min(limit, MAX_SITE_PAGES_PER_WORKSPACE - pages)
    if (pageCap <= 0) return { refused: 'workspace_pages_full' }

    const [site] = await tx.insert(kbUrlSites).values({
      orgId, host, pathPrefix, rootUrl: url.href, pageCap,
    }).returning()
    return { site, created: true }
  }, { isolationLevel: 'read committed' })
}
