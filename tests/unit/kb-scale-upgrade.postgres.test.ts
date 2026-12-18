import { randomUUID } from 'node:crypto'
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { describe, expect, it, vi } from 'vitest'
import { runMigrations } from '@/lib/db/migrate'
import { backfillArticleSortAt } from '@/lib/db/queries/kb-sort-at-backfill'
import { articleCapForOrg } from '@/lib/kb/limits'
import { createOwnDatabase } from './helpers/pg-own-database'

const h = vi.hoisted(() => ({ getDb: vi.fn() }))
vi.mock('@/lib/db/drizzle', () => ({ getDb: h.getDb }))

const adminUrl = process.env.TEST_ACTIVITY_DATABASE_URL
const articleCount = 50_000

describe.skipIf(!adminUrl)('knowledge base upgrade with an existing large workspace', () => {
  it('upgrades from 0110 while article writes are active and keeps the list, counter and vector index usable', async () => {
    const own = await createOwnDatabase(adminUrl!, `kb_upgrade_${randomUUID().replaceAll('-', '')}`)
    const dir = mkdtempSync(path.join(tmpdir(), 'kb-upgrade-'))
    const migrations = path.join(dir, 'drizzle')
    const source = path.resolve('drizzle')
    const files = readdirSync(source).filter((file) => file.endsWith('.sql')).sort()
    const db = postgres(own.url, {
      prepare: false,
      onnotice: () => {},
      connection: { statement_timeout: 600_000, maintenance_work_mem: '512MB', max_parallel_maintenance_workers: 0 },
    })
    const writer = postgres(own.url, {
      prepare: false,
      onnotice: () => {},
      connection: { statement_timeout: 180_000 },
    })
    let stopWriter = false
    let activeWrites: Promise<void> | undefined
    let restoreCwd: (() => void) | undefined

    try {
      mkdirSync(migrations)
      for (const file of files.filter((name) => name < '0111')) {
        copyFileSync(path.join(source, file), path.join(migrations, file))
      }
      const cwd = vi.spyOn(process, 'cwd').mockReturnValue(dir)
      restoreCwd = () => cwd.mockRestore()
      h.getDb.mockReturnValue(drizzle(db))
      await runMigrations()

      const model = 'text-embedding-3-small'
      const [workspace, control] = await db<{ id: number }[]>`
        INSERT INTO orgs (name, embedding_model_in_use)
        VALUES ('Large test workspace', ${model}), ('Concurrent writer', ${model}) RETURNING id
      `
      // Seed realistic vector and JSON sizes with many clusters and noisy neighbours.
      await db`
        WITH centres AS MATERIALIZED (
          SELECT c, array_agg(sin(c * d * 0.13)::real ORDER BY d)::vector(1536) AS v
          FROM generate_series(1, 256) AS c CROSS JOIN generate_series(1, 1536) AS d
          GROUP BY c
        )
        INSERT INTO kb_articles (org_id, question, answer, embedding, embedding_vec, model)
        SELECT ${workspace.id}, 'Question ' || n, 'Answer ' || n, article.v::text, article.v, ${model}
        FROM generate_series(1, ${articleCount}) AS samples(n)
        JOIN centres ON centres.c = n % 256 + 1
        CROSS JOIN LATERAL (
          SELECT l2_normalize(centres.v + array_agg((0.3 * (random() - 0.5))::real)::vector(1536)) AS v
          FROM generate_series(1, 1536) WHERE n > 0
        ) AS article
      `
      const [controlArticle] = await db<{ id: number }[]>`
        INSERT INTO kb_articles (org_id, question, answer, embedding, model)
        VALUES (${control.id}, 'Control', 'Answer', '[]', ${model}) RETURNING id
      `
      for (const file of files.filter((name) => name >= '0111')) {
        copyFileSync(path.join(source, file), path.join(migrations, file))
      }

      const writeDurations: number[] = []
      const writeArticle = async () => {
        const started = performance.now()
        await writer`UPDATE kb_articles SET updated_at = clock_timestamp()::text WHERE id = ${controlArticle.id}`
        writeDurations.push(performance.now() - started)
      }
      await writeArticle()
      activeWrites = (async () => {
        while (!stopWriter) {
          await writeArticle()
          await wait(100)
        }
      })()

      const upgradeStarted = performance.now()
      try {
        await Promise.race([runMigrations(), activeWrites])
      } finally {
        stopWriter = true
        await activeWrites
      }
      const migrationMs = Math.round(performance.now() - upgradeStarted)

      const startupStarted = performance.now()
      await runMigrations()
      const startupMigrationCheckMs = Math.round(performance.now() - startupStarted)
      expect(await db`SELECT filename FROM __custom_migrations ORDER BY filename`).toEqual(
        files.map((filename) => ({ filename }))
      )
      expect(writeDurations.length).toBeGreaterThan(1)

      let backfilled = 0
      for (let n = await backfillArticleSortAt(); n > 0; n = await backfillArticleSortAt()) backfilled += n
      expect(backfilled).toBeGreaterThanOrEqual(articleCount)
      const [state] = await db`
        SELECT count(*)::int AS rows, count(sort_at)::int AS sorted,
          (SELECT n FROM kb_org_article_counts WHERE org_id = ${workspace.id}) AS counter
        FROM kb_articles WHERE org_id = ${workspace.id}
      `
      expect(state).toEqual({ rows: articleCount, sorted: articleCount, counter: articleCount })

      vi.stubEnv('DEPLOYMENT_MODE', 'cloud')
      expect(await articleCapForOrg(workspace.id)).toBe(10_000)
      await db`INSERT INTO org_feature_flags (org_id, key, value) VALUES (${workspace.id}, 'kb_article_limit', '50000')`
      expect(await articleCapForOrg(workspace.id)).toBe(50_000)
      expect(await articleCapForOrg(control.id)).toBe(10_000)

      await db`INSERT INTO org_feature_flags (org_id, key, value) VALUES (${control.id}, 'kb_article_limit', '1')`
      const [liveSource, stagedSource] = await db<{ id: number }[]>`
        INSERT INTO kb_sources (org_id, filename, file_type, size_bytes, published)
        VALUES (${control.id}, 'live', 'notion', 0, 1), (${control.id}, 'staging', 'notion', 0, 0) RETURNING id
      `
      await db`UPDATE kb_articles SET source_id = ${liveSource.id} WHERE id = ${controlArticle.id}`
      const [first, second] = await db<{ id: number }[]>`
        INSERT INTO kb_articles (org_id, source_id, question, answer, embedding, model, published)
        VALUES
          (${control.id}, ${stagedSource.id}, 'First', 'Answer', '[]', ${model}, 0),
          (${control.id}, ${stagedSource.id}, 'Second', 'Answer', '[]', ${model}, 0)
        RETURNING id
      `
      const { swapKBSource } = await import('@/lib/db/queries/kb-sources')
      const swap = { orgId: control.id, newSourceId: stagedSource.id, targetFilename: 'live', published: 1 as const }
      await expect(swapKBSource(swap)).rejects.toThrow('article limit')
      expect(await db`SELECT id FROM kb_articles WHERE org_id = ${control.id} AND published = 1`).toEqual([controlArticle])
      await db`DELETE FROM kb_articles WHERE id = ${second.id}`
      await swapKBSource(swap)
      expect(await db`SELECT id FROM kb_articles WHERE org_id = ${control.id}`).toEqual([first])

      restoreCwd()
      restoreCwd = undefined
      const { listArticlesPage } = await import('@/lib/db/queries/kb-list')
      const page = await listArticlesPage(workspace.id, { limit: 50, sort: 'newest', reviewFilter: 'all', resolutionsOnly: false })
      expect(page.articles).toHaveLength(50)
      expect(page.nextCursor).toBeTruthy()
      const [index] = await db`
        SELECT indisvalid FROM pg_index WHERE indexrelid = 'idx_kb_articles_embedding_hv'::regclass
      `
      expect(index?.indisvalid).toBe(true)

      console.info('KB upgrade timings (ms)', {
        articles: articleCount,
        migrations: migrationMs,
        startupMigrationCheck: startupMigrationCheckMs,
        maxArticleWrite: Math.round(Math.max(...writeDurations)),
        sampledWrites: writeDurations.length,
      })
    } finally {
      stopWriter = true
      restoreCwd?.()
      vi.unstubAllEnvs()
      try {
        await Promise.all([db.end({ timeout: 5 }), writer.end({ timeout: 5 })])
      } finally {
        try {
          await own.drop()
        } finally {
          rmSync(dir, { recursive: true, force: true })
        }
      }
    }
  }, 900_000)
})
