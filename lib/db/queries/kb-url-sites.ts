import { and, eq, ne, sql } from 'drizzle-orm'
import { getDb } from '@/lib/db/drizzle'
import { kbUrlPages, kbUrlSites } from '@/lib/db/schema'
import { canonicalHost, MAX_URL_CHARS, normalizePathPrefix } from '@/lib/ingest/site/scope'
import { parseImportUrl, type ValidatedImportUrl } from '@/lib/ingest/url-validation'
import { MAX_LIFETIME_SCRAPE_ATTEMPTS, MAX_SITE_PAGES_PER_WORKSPACE, MAX_SITES_PER_WORKSPACE, sitePageCapForOrg } from '@/lib/kb/site-limits'
import type { Tx } from './kb-sources'
import type { KbSyncJob } from './kb-sync-jobs'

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

/** Remove a site that was just added and has no pages, for example when its first import was refused. */
export async function discardEmptySite(orgId: number, siteId: number): Promise<void> {
  await getDb().execute(sql`
    DELETE FROM kb_url_sites s
    WHERE s.id = ${siteId} AND s.org_id = ${orgId}
      AND NOT EXISTS (SELECT 1 FROM kb_url_pages p WHERE p.site_id = s.id AND p.org_id = s.org_id)
      AND NOT EXISTS (SELECT 1 FROM kb_sync_jobs j WHERE j.site_id = s.id AND j.org_id = s.org_id AND j.status IN ('queued', 'running'))
  `)
}

type WebsiteSourceSummary = {
  id: number
  rootUrl: string
  pathPrefix: string
  status: 'active'
  pagesFound: number
  lastSyncedAt: string | null
  counts: { ingested: number; failed: number; pending: number; overCap: number; skipped: number }
  articleCount: number
  failedPages: { url: string; title: string | null; lastError: string | null }[]
  job: {
    status: KbSyncJob['status']
    progress: number
    total: number
    currentItem: string | null
    notBefore: string | null
    queuedAt: string
    syncedCount: number
    detail: string | null
  } | null
}

export async function listWebsiteSources(orgId: number): Promise<WebsiteSourceSummary[]> {
  const rows = await getDb().execute<WebsiteSourceSummary>(sql`
    SELECT site.id, site.root_url AS "rootUrl", site.path_prefix AS "pathPrefix",
           site.status, site.pages_found AS "pagesFound", site.last_synced_at AS "lastSyncedAt",
           page_counts.counts, articles.count AS "articleCount",
           failures.pages AS "failedPages", latest.job
    FROM kb_url_sites site
    CROSS JOIN LATERAL (
      SELECT jsonb_build_object(
        'ingested', count(*) FILTER (WHERE status = 'ingested'),
        'failed', count(*) FILTER (WHERE status = 'failed'),
        'pending', count(*) FILTER (WHERE status IN ('pending', 'scraping', 'scraped')),
        'overCap', count(*) FILTER (WHERE status = 'over_cap'),
        'skipped', count(*) FILTER (WHERE status = 'skipped')
      ) AS counts
      FROM kb_url_pages
      WHERE site_id = site.id AND org_id = site.org_id
    ) page_counts
    CROSS JOIN LATERAL (
      SELECT count(*)::int AS count
      FROM (
        SELECT DISTINCT source_id
        FROM kb_url_pages
        WHERE site_id = site.id AND org_id = site.org_id AND source_id IS NOT NULL
      ) linked
      JOIN kb_sources source ON source.id = linked.source_id AND source.org_id = site.org_id
      JOIN kb_articles article ON article.source_id = source.id AND article.org_id = site.org_id
    ) articles
    CROSS JOIN LATERAL (
      SELECT coalesce(jsonb_agg(
        jsonb_build_object('url', page.url, 'title', page.title, 'lastError', page.last_error)
        ORDER BY page.id
      ), '[]'::jsonb) AS pages
      FROM (
        SELECT id, url, title, last_error
        FROM kb_url_pages
        WHERE site_id = site.id AND org_id = site.org_id AND status = 'failed'
        ORDER BY id
        LIMIT 20
      ) page
    ) failures
    LEFT JOIN LATERAL (
      SELECT jsonb_build_object(
        'status', status, 'progress', progress, 'total', total,
        'currentItem', current_item, 'notBefore', not_before, 'queuedAt', queued_at,
        'syncedCount', synced_count, 'detail', detail
      ) AS job
      FROM kb_sync_jobs
      WHERE site_id = site.id AND org_id = site.org_id AND kind = 'url_site'
      ORDER BY created_at DESC, id DESC
      LIMIT 1
    ) latest ON true
    WHERE site.org_id = ${orgId} AND site.status = 'active'
    ORDER BY site.created_at DESC, site.id DESC
  `)
  return [...rows]
}

/**
 * Put a site's failed pages back in the queue with a fresh attempt count. A page
 * that has already used all of its lifetime attempts stays failed, so a page that
 * can never be read is not retried forever. Returns how many pages were reset.
 */
export async function retryFailedSitePages(orgId: number, siteId: number): Promise<number> {
  const rows = await getDb()
    .update(kbUrlPages)
    .set({ status: 'pending', scrapeAttempts: 0, lastError: null })
    .where(and(
      eq(kbUrlPages.orgId, orgId),
      eq(kbUrlPages.siteId, siteId),
      eq(kbUrlPages.status, 'failed'),
      sql`${kbUrlPages.lifetimeScrapeAttempts} < ${MAX_LIFETIME_SCRAPE_ATTEMPTS}`,
    ))
    .returning({ id: kbUrlPages.id })
  return rows.length
}
