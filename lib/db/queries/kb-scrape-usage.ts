import { and, eq, gte, sql } from 'drizzle-orm'
import { getDb } from '@/lib/db/drizzle'
import { kbInstall, kbSiteImportLog } from '@/lib/db/schema'
import { MAX_USAGE_PAGES, utcDay } from '@/lib/kb/site-limits'
import type { Tx } from './kb-sources'

export type SiteImportLogKind = 'import' | 'retry'

/** Reserve a day's pages inside the transaction that records the work to send. */
export async function reservePages(
  tx: Tx,
  orgId: number,
  want: number,
  limits: { org: number | null; platform: number | null },
  day = utcDay(),
): Promise<{ granted: number; blockedBy: 'org' | 'platform' | null }> {
  if (!Number.isSafeInteger(orgId) || orgId < 1 || orgId > MAX_USAGE_PAGES) throw new RangeError('Invalid workspace id')
  if (!Number.isSafeInteger(want) || want < 0 || want > MAX_USAGE_PAGES) throw new RangeError('Invalid page count')
  if (want === 0) return { granted: 0, blockedBy: null }

  // Every reservation acquires the shared row before the workspace row.
  await tx.execute(sql`
    INSERT INTO kb_scrape_usage (org_id, day) VALUES (0, ${day}::date), (${orgId}, ${day}::date)
    ON CONFLICT DO NOTHING
  `)
  const [platform, workspace] = await tx.execute<{ pages: number }>(sql`
    SELECT pages FROM kb_scrape_usage
    WHERE day = ${day}::date AND org_id IN (0, ${orgId})
    ORDER BY org_id FOR UPDATE
  `)
  if (!platform || !workspace) throw new Error('Website import usage rows are missing')
  const platformRoom = Math.max(0, (limits.platform ?? MAX_USAGE_PAGES) - platform.pages)
  const orgRoom = Math.max(0, (limits.org ?? MAX_USAGE_PAGES) - workspace.pages)
  const granted = Math.min(want, platformRoom, orgRoom)
  if (granted === 0) return { granted, blockedBy: platformRoom === 0 ? 'platform' : 'org' }

  await tx.execute(sql`
    UPDATE kb_scrape_usage SET pages = pages + ${granted}
    WHERE day = ${day}::date AND org_id IN (0, ${orgId})
  `)
  return { granted, blockedBy: null }
}

export async function recordSiteImport(orgId: number, siteKey: string, kind: SiteImportLogKind): Promise<void> {
  await getDb().insert(kbSiteImportLog).values({ orgId, siteKey, kind })
}

export async function countSiteImports(orgId: number, siteKey: string, kind: SiteImportLogKind, sinceMs: number): Promise<number> {
  const [row] = await getDb()
    .select({ count: sql<number>`count(*)::int` })
    .from(kbSiteImportLog)
    .where(and(
      eq(kbSiteImportLog.orgId, orgId),
      eq(kbSiteImportLog.siteKey, siteKey),
      eq(kbSiteImportLog.kind, kind),
      gte(kbSiteImportLog.createdAt, new Date(Date.now() - sinceMs).toISOString()),
    ))
  return row?.count ?? 0
}

let installId: string | undefined

export async function getInstallId(): Promise<string> {
  if (installId) return installId
  const [row] = await getDb().select({ id: kbInstall.installId }).from(kbInstall).where(eq(kbInstall.id, 1))
  if (!row) throw new Error('Website import installation id is missing')
  installId = row.id
  return installId
}
