import { and, eq, sql } from 'drizzle-orm'
import { getDb } from '../drizzle'
import { kbArticles } from '../schema'
import { answerableArticle } from './kb'
import { decideReadiness, type KnowledgeReadiness, type SourceRun } from '@/lib/kb/readiness'

/**
 * Whether the workspace can answer from what it has, whichever way it got
 * there. "Can answer" is the answer path's own filter, and only existence is
 * asked, so this stays cheap on a large knowledge base.
 */
export async function getKnowledgeReadiness(orgId: number): Promise<KnowledgeReadiness> {
  if (await anyArticle(and(...answerableArticle(orgId)))) return { state: 'ready' }
  const [hasArticles, runs] = await Promise.all([anyArticle(eq(kbArticles.orgId, orgId)), latestRuns(orgId)])
  return decideReadiness({ answerable: false, hasArticles, runs })
}

async function anyArticle(where: ReturnType<typeof and>): Promise<boolean> {
  const rows = await getDb().select({ id: kbArticles.id }).from(kbArticles).where(where).limit(1)
  return rows.length > 0
}

/** The latest run of every source still connected, newest first. A removed source's old failure says nothing about setup. */
async function latestRuns(orgId: number): Promise<SourceRun[]> {
  return (await getDb().execute(sql`
    SELECT status, detail, progress, total, source FROM (
      SELECT DISTINCT ON (j.kind, COALESCE(j.repo_id, 0), COALESCE(j.site_id, 0))
        j.id, j.status, j.detail, j.progress, j.total,
        CASE j.kind WHEN 'github_repo' THEN r.owner || '/' || r.repo WHEN 'notion' THEN 'Notion' ELSE j.site_host END AS source
      FROM kb_sync_jobs j
      LEFT JOIN github_repos r ON r.id = j.repo_id AND r.org_id = j.org_id
      LEFT JOIN kb_url_sites s ON s.id = j.site_id AND s.org_id = j.org_id AND s.status = 'active'
      LEFT JOIN notion_connections n ON n.org_id = j.org_id AND j.kind = 'notion'
      WHERE j.org_id = ${orgId}
        AND COALESCE(r.id, s.id, n.id) IS NOT NULL
      ORDER BY j.kind, COALESCE(j.repo_id, 0), COALESCE(j.site_id, 0), j.created_at::timestamptz DESC, j.id DESC
    ) latest
    ORDER BY id DESC
  `)) as unknown as SourceRun[]
}
