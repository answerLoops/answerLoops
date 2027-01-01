import { randomUUID } from 'node:crypto'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { runMigrations } from '@/lib/db/migrate'
import { searchArticles } from '@/lib/db/queries/kb'
import { getKnowledgeReadiness } from '@/lib/db/queries/kb-readiness'
import { createOwnDatabase, type OwnDatabase } from './helpers/pg-own-database'

const h = vi.hoisted(() => ({ getDb: vi.fn() }))
vi.mock('@/lib/db/drizzle', () => h)

// Setup says "Your knowledge is ready" exactly when an answer could use
// something, so each case is checked against searchArticles itself on a real
// database with the shipped migrations.

const url = process.env.TEST_ACTIVITY_DATABASE_URL
const MODEL = 'text-embedding-3-small'
const DIMENSIONS = 1536
const VECTOR = Array.from({ length: DIMENSIONS }, (_, i) => (i === 0 ? 1 : 0))

describe.skipIf(!url)('knowledge readiness on PostgreSQL', () => {
  let own: OwnDatabase
  let client: postgres.Sql

  beforeAll(async () => {
    own = await createOwnDatabase(url!, `kb_readiness_${randomUUID().replaceAll('-', '')}`)
    client = postgres(own.url, { max: 2, prepare: false, onnotice: () => {} })
    h.getDb.mockReturnValue(drizzle(client))
    await runMigrations()
  }, 120_000)

  afterAll(async () => {
    await client?.end()
    await own?.drop()
  })

  const newOrg = async (model: string | null = MODEL) =>
    (await client<{ id: number }[]>`INSERT INTO orgs (name, embedding_model_in_use) VALUES ('Workspace', ${model}) RETURNING id`)[0].id

  const addSource = async (org: number, fileType: string) =>
    (await client<{ id: number }[]>`INSERT INTO kb_sources (org_id, filename, file_type, size_bytes) VALUES (${org}, ${`from ${fileType}`}, ${fileType}, 0) RETURNING id`)[0].id

  const addArticle = async (org: number, over: { published?: 0 | 1; reviewState?: string; model?: string; embedded?: boolean; sourceId?: number | null } = {}) => {
    const { published = 1, reviewState = 'current', model = MODEL, embedded = true, sourceId = null } = over
    await client`
      INSERT INTO kb_articles (org_id, question, answer, embedding, model, published, review_state, source_id, embedding_vec)
      VALUES (${org}, 'How do I reset my password?', 'Open Settings.', '[]', ${model}, ${published}, ${reviewState}, ${sourceId},
        ${embedded ? `[${VECTOR.join(',')}]` : null}::vector)`
  }

  const addRepo = async (org: number, repo = `docs-${randomUUID().slice(0, 8)}`) =>
    (await client<{ id: number }[]>`INSERT INTO github_repos (org_id, installation_id, owner, repo) VALUES (${org}, 1, 'acme', ${repo}) RETURNING id`)[0].id

  const addRun = (org: number, repoId: number, status: string, over: { detail?: string; progress?: number; total?: number; createdAt?: string } = {}) => client`
    INSERT INTO kb_sync_jobs (org_id, kind, repo_id, status, detail, progress, total, created_at)
    VALUES (${org}, 'github_repo', ${repoId}, ${status}, ${over.detail ?? null}, ${over.progress ?? 0}, ${over.total ?? 0}, ${over.createdAt ?? new Date().toISOString()})`

  /** What an answer would find for a question that matches every test article exactly. */
  const answerFinds = async (org: number) => (await searchArticles(VECTOR, 5, org)).length > 0

  it.each(['github', 'github-discussion', 'notion', 'url', 'pdf', 'md', null])('is ready with one usable article from %s', async (fileType) => {
    const org = await newOrg()
    await addArticle(org, { sourceId: fileType ? await addSource(org, fileType) : null })
    expect(await getKnowledgeReadiness(org)).toEqual({ state: 'ready' })
    expect(await answerFinds(org)).toBe(true)
  })

  it.each([
    ['unpublished', { published: 0 as const }],
    ['superseded', { reviewState: 'superseded' }],
    ['embedded on another model', { model: 'nomic-embed-text' }],
    ['not embedded', { embedded: false }],
  ])('is not ready when the only article is %s, and an answer finds nothing either', async (_name, over) => {
    const org = await newOrg()
    await addArticle(org, over)
    expect(await getKnowledgeReadiness(org)).toEqual({ state: 'not_usable' })
    expect(await answerFinds(org)).toBe(false)

    await addArticle(org)
    expect(await getKnowledgeReadiness(org)).toEqual({ state: 'ready' })
    expect(await answerFinds(org)).toBe(true)
  })

  it('is empty for a new workspace, whatever other workspaces hold', async () => {
    const other = await newOrg()
    await addArticle(other)
    await addRun(other, await addRepo(other), 'running')
    const org = await newOrg(null)
    expect(await getKnowledgeReadiness(org)).toEqual({ state: 'empty' })
  })

  it('does not count a connection without content or a run', async () => {
    const org = await newOrg()
    await addRepo(org)
    expect(await getKnowledgeReadiness(org)).toEqual({ state: 'empty' })
  })

  it('reports a queued and then a running sync, and is ready once content is there even while it runs', async () => {
    const org = await newOrg()
    const repo = await addRepo(org, 'handbook')
    await addRun(org, repo, 'queued')
    expect(await getKnowledgeReadiness(org)).toEqual({ state: 'importing', source: 'acme/handbook', progress: 0, total: 0 })

    await client`UPDATE kb_sync_jobs SET status = 'running', progress = 3, total = 12 WHERE org_id = ${org}`
    expect(await getKnowledgeReadiness(org)).toEqual({ state: 'importing', source: 'acme/handbook', progress: 3, total: 12 })

    await addArticle(org)
    expect(await getKnowledgeReadiness(org)).toEqual({ state: 'ready' })
  })

  it('goes by the latest run of each source', async () => {
    const org = await newOrg()
    const repo = await addRepo(org, 'guides')
    await addRun(org, repo, 'failed', { detail: 'The knowledge base is full.', createdAt: '2026-12-01T10:00:00Z' })
    expect(await getKnowledgeReadiness(org)).toEqual({ state: 'failed', source: 'acme/guides', detail: 'The knowledge base is full.' })

    // A later run that finished without finding anything to add.
    await addRun(org, repo, 'succeeded', { createdAt: '2026-12-02T10:00:00Z' })
    expect(await getKnowledgeReadiness(org)).toEqual({ state: 'not_usable' })

    // A second source that failed is still reported.
    await addRun(org, await addRepo(org, 'api'), 'failed', { createdAt: '2026-12-01T09:00:00Z' })
    expect(await getKnowledgeReadiness(org)).toEqual({ state: 'failed', source: 'acme/api', detail: null })
  })

  it('names a website import by its host and a Notion sync as Notion', async () => {
    const org = await newOrg()
    const [site] = await client<{ id: number }[]>`
      INSERT INTO kb_url_sites (org_id, host, root_url, path_prefix, page_cap) VALUES (${org}, 'docs.example.com', 'https://docs.example.com/', '/', 100) RETURNING id`
    await client`INSERT INTO kb_sync_jobs (org_id, kind, site_id, site_host) VALUES (${org}, 'url_site', ${site.id}, 'docs.example.com')`
    expect(await getKnowledgeReadiness(org)).toMatchObject({ state: 'importing', source: 'docs.example.com' })

    const notion = await newOrg()
    await client`INSERT INTO notion_connections (org_id, access_token) VALUES (${notion}, 'x')`
    await client`INSERT INTO kb_sync_jobs (org_id, kind, status) VALUES (${notion}, 'notion', 'failed')`
    expect(await getKnowledgeReadiness(notion)).toMatchObject({ state: 'failed', source: 'Notion' })
  })

  it('leaves out a source that was disconnected', async () => {
    const org = await newOrg()
    const repo = await addRepo(org)
    await addRun(org, repo, 'failed')
    await client`DELETE FROM github_repos WHERE id = ${repo}`
    expect(await getKnowledgeReadiness(org)).toEqual({ state: 'empty' })
  })
})
