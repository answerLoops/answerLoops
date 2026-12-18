import { and, eq, sql } from 'drizzle-orm'
import { getDb } from '../drizzle'
import { ARTICLE_SORT_KEY } from './kb'
import { kbArticles, kbSources } from '../schema'
import { buildCoverage, COVERAGE_MAX_ARTICLES, type Coverage, type CoverageSummary } from '@/lib/kb/coverage'

// Mirrors retrieval (searchArticles): an article is only found when it has
// a vector AND that vector was made by the workspace's pinned embedding
// model. One from any other model waits for the re-embed job.
const searchableSql = (orgId: number) =>
  sql`(${kbArticles.embeddingVec} IS NOT NULL AND ${kbArticles.model} = (SELECT embedding_model_in_use FROM orgs WHERE id = ${orgId})) IS TRUE`

/**
 * Workspace-wide counts for the summary, over every article the org has rather
 * than the capped list. Uses the same definitions as statusOf in lib/kb/coverage.ts.
 */
async function getCoverageSummary(orgId: number): Promise<CoverageSummary> {
  const searchable = searchableSql(orgId)
  const [row] = await getDb()
    .select({
      total: sql<number>`count(*)::int`,
      live: sql<number>`(count(*) FILTER (WHERE ${kbArticles.published} = 1 AND ${searchable}))::int`,
      unpublished: sql<number>`(count(*) FILTER (WHERE ${kbArticles.published} <> 1))::int`,
      notSearchable: sql<number>`(count(*) FILTER (WHERE ${kbArticles.published} = 1 AND NOT ${searchable}))::int`,
      sources: sql<number>`count(DISTINCT ${kbArticles.sourceId})::int`,
    })
    .from(kbArticles)
    .where(eq(kbArticles.orgId, orgId))
  return row
}

/**
 * The most recently updated articles an org has, with the facts retrieval depends on, grouped by
 * where it came from. Org-scoped on both tables: the source join repeats the
 * org condition so a source id can never pull in another org's filename.
 */
export async function getKnowledgeCoverage(orgId: number): Promise<Coverage> {
  const [rows, summary] = await Promise.all([loadRows(orgId), getCoverageSummary(orgId)])
  const truncated = rows.length > COVERAGE_MAX_ARTICLES
  return buildCoverage(truncated ? rows.slice(0, COVERAGE_MAX_ARTICLES) : rows, truncated, summary)
}

async function loadRows(orgId: number) {
  return getDb()
    .select({
      id: kbArticles.id,
      title: kbArticles.question,
      published: kbArticles.published,
      searchable: sql<boolean>`${searchableSql(orgId)}`,
      sourceId: kbArticles.sourceId,
      sourceTicketId: kbArticles.sourceTicketId,
      sourceName: kbSources.filename,
      sourceType: kbSources.fileType,
    })
    .from(kbArticles)
    .leftJoin(kbSources, and(eq(kbSources.id, kbArticles.sourceId), eq(kbSources.orgId, orgId)))
    .where(eq(kbArticles.orgId, orgId))
    // Newest first, same expression as idx_kb_articles_org_sort so the planner can use it.
    .orderBy(sql`${ARTICLE_SORT_KEY} DESC`, sql`${kbArticles.id} DESC`)
    // One extra row tells us whether there was more than we are willing to send.
    .limit(COVERAGE_MAX_ARTICLES + 1)
}
