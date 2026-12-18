import { sql } from 'drizzle-orm'
import { getDb } from '../drizzle'

// Migration 0120 keeps a copy of every source and article it removed while
// combining repeated URL sources, so a bad merge can be undone by hand. The
// copies hold full article text and embeddings, so they are not kept forever.
const ARCHIVE_MIGRATION = '0120_kb_url_source_dedupe.sql'
export const URL_DEDUPE_ARCHIVE_RETENTION_DAYS = 30

/**
 * Drops the migration 0120 archive tables once they are older than the
 * retention window, counted from when that migration was applied. Returns true
 * when it dropped them. Does nothing before the migration has run, inside the
 * window, or after the tables are already gone.
 */
export async function retireUrlDedupeArchives(
  retentionDays = URL_DEDUPE_ARCHIVE_RETENTION_DAYS,
): Promise<boolean> {
  const [due] = await getDb().execute<{ due: boolean }>(sql`
    SELECT (applied_at < now() - (${retentionDays}::integer * interval '1 day')) AS due
    FROM __custom_migrations WHERE filename = ${ARCHIVE_MIGRATION}
  `)
  if (!due?.due) return false
  const [present] = await getDb().execute<{ present: boolean }>(sql`
    SELECT (to_regclass('kb_articles_dedupe_0120') IS NOT NULL
         OR to_regclass('kb_sources_dedupe_0120') IS NOT NULL) AS present
  `)
  if (!present?.present) return false
  await getDb().execute(sql`DROP TABLE IF EXISTS kb_articles_dedupe_0120, kb_sources_dedupe_0120`)
  return true
}
