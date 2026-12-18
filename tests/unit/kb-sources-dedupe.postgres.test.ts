import { randomUUID } from 'node:crypto'
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { describe, expect, it, vi } from 'vitest'
import { runMigrations } from '@/lib/db/migrate'
import { hardPurgeOrg } from '@/lib/db/queries/orgs'
import { createOwnDatabase } from './helpers/pg-own-database'

const h = vi.hoisted(() => ({ getDb: vi.fn() }))
vi.mock('@/lib/db/drizzle', () => h)
const url = process.env.TEST_ACTIVITY_DATABASE_URL
const migration = '0120_kb_url_source_dedupe.sql'

describe.skipIf(!url)('URL source cleanup on PostgreSQL', () => {
  it('keeps distinct articles and preserves history when old URL sources are consolidated', async () => {
    const own = await createOwnDatabase(url!, `kb_dedupe_${randomUUID().replaceAll('-', '')}`)
    const sql = postgres(own.url, { prepare: false, onnotice: () => {} })
    const root = mkdtempSync(path.join(tmpdir(), 'kb-dedupe-'))
    const migrations = path.join(root, 'drizzle')
    const original = path.resolve('drizzle')
    let restore: (() => void) | undefined

    try {
      mkdirSync(migrations)
      for (const file of readdirSync(original).filter((file) => file.endsWith('.sql') && file < migration)) {
        copyFileSync(path.join(original, file), path.join(migrations, file))
      }
      const cwd = vi.spyOn(process, 'cwd').mockReturnValue(root)
      restore = () => cwd.mockRestore()
      h.getDb.mockReturnValue(drizzle(sql))
      await runMigrations()

      const [org, otherOrg] = await sql<{ id: number }[]>`
        INSERT INTO orgs (name) VALUES ('Website owner'), ('Other workspace') RETURNING id
      `
      const address = 'https://docs.example.org/setup'
      const [keepSource, oldSource, unrelated, otherSource, otherDuplicate] = await sql<{ id: number }[]>`
        INSERT INTO kb_sources (org_id, filename, file_type, size_bytes, chunk_count) VALUES
          (${org.id}, ${address}, 'url', 20, 99),
          (${org.id}, ${address}, 'url', 40, 6),
          (${org.id}, ${address}, 'md', 10, 0),
          (${otherOrg.id}, ${address}, 'url', 10, 0),
          (${otherOrg.id}, ${address}, 'url', 10, 0)
        RETURNING id
      `
      const model = 'text-embedding-3-small'
      const fixtureArticles = [
        { source: keepSource.id, q: 'Setup', published: 1, state: 'current' },
        { source: oldSource.id, q: 'Setup', published: 1, state: 'current' },
        { source: oldSource.id, q: 'Setup', published: 0, state: 'current' },
        { source: oldSource.id, q: 'Setup', published: 1, state: 'needs_review' },
        { source: oldSource.id, q: 'Install', published: 1, state: 'current' },
        { source: keepSource.id, q: 'Old setup', published: 1, state: 'superseded' },
      ]
      const ids: number[] = []
      for (const article of fixtureArticles) {
        const [row] = await sql<{ id: number }[]>`
          INSERT INTO kb_articles (org_id, source_id, question, answer, embedding, model, published, review_state)
          VALUES (${org.id}, ${article.source}, ${article.q}, 'Open settings', '[]', ${model}, ${article.published}, ${article.state})
          RETURNING id
        `
        ids.push(row.id)
      }
      const [loser, edited, unpublished, needsReview, distinct, superseded] = ids
      await sql`UPDATE kb_articles SET superseded_by_article_id = ${loser} WHERE id = ${superseded}`
      await sql`
        INSERT INTO kb_article_events (org_id, article_id, type, origin) VALUES
          (${org.id}, ${loser}, 'created', 'import'),
          (${org.id}, ${loser}, 'verified', 'manual'),
          (${org.id}, ${edited}, 'edited', 'manual')
      `
      await sql`
        INSERT INTO kb_article_usage (article_id, org_id, day, answers) VALUES
          (${loser}, ${org.id}, '2026-10-01', 2),
          (${edited}, ${org.id}, '2026-10-01', 3),
          (${loser}, ${org.id}, '2026-10-02', 1)
      `
      const [review] = await sql<{ id: number }[]>`
        INSERT INTO kb_review_items (org_id, source, question, answer, article_id)
        VALUES (${org.id}, 'widget', 'Setup', 'Open settings', ${loser}) RETURNING id
      `
      const traced = randomUUID()
      const shared = randomUUID()
      await sql`
        INSERT INTO kb_answers (id, org_id, surface, outcome) VALUES
          (${traced}, ${org.id}, 'widget', 'generated'),
          (${shared}, ${org.id}, 'widget', 'generated')
      `
      const [ref] = await sql<{ id: number }[]>`
        INSERT INTO kb_answer_references (answer_id, article_id, article_content_hash, rank) VALUES
          (${traced}, ${loser}, 'original revision', 1),
          (${shared}, ${loser}, 'same answer revision', 1),
          (${shared}, ${edited}, 'edited revision', 2)
        RETURNING id
      `
      const [assessment] = await sql<{ id: number }[]>`
        INSERT INTO kb_support_assessments
          (org_id, answer_id, method, method_version, rubric_version, execution_state, answer_summary)
        VALUES (${org.id}, ${traced}, 'test', 1, 1, 'completed', 'supporting') RETURNING id
      `
      const [finding] = await sql<{ id: number }[]>`
        INSERT INTO kb_support_article_findings (assessment_id, reference_id, article_content_hash, summary)
        VALUES (${assessment.id}, ${ref.id}, 'original revision', 'supporting') RETURNING id
      `
      copyFileSync(path.join(original, migration), path.join(migrations, migration))
      await runMigrations()

      const sources = await sql`SELECT id, chunk_count FROM kb_sources WHERE filename = ${address} ORDER BY id`
      expect(sources).toEqual([
        { id: keepSource.id, chunk_count: 5 },
        { id: unrelated.id, chunk_count: 0 },
        { id: otherSource.id, chunk_count: 0 },
      ])
      const rows = await sql`
        SELECT id, source_id, superseded_by_article_id FROM kb_articles WHERE org_id = ${org.id} ORDER BY id
      `
      expect(rows).toEqual([edited, unpublished, needsReview, distinct, superseded].map((id) => ({
        id, source_id: keepSource.id, superseded_by_article_id: id === superseded ? edited : null,
      })))
      expect(await sql`SELECT type FROM kb_article_events WHERE article_id = ${edited} ORDER BY type`)
        .toEqual([{ type: 'created' }, { type: 'edited' }, { type: 'verified' }])
      expect(await sql`SELECT day::text, answers FROM kb_article_usage WHERE article_id = ${edited} ORDER BY day`)
        .toEqual([{ day: '2026-10-01', answers: 5 }, { day: '2026-10-02', answers: 1 }])
      expect(await sql`SELECT article_id FROM kb_review_items WHERE id = ${review.id}`).toEqual([{ article_id: edited }])
      expect(await sql`SELECT article_id, article_content_hash FROM kb_answer_references WHERE answer_id = ${traced}`)
        .toEqual([{ article_id: edited, article_content_hash: 'original revision' }])
      expect(await sql`SELECT id FROM kb_support_article_findings WHERE id = ${finding.id}`).toEqual([finding])
      expect(await sql`SELECT article_id FROM kb_answer_references WHERE answer_id = ${shared} AND article_id IS NOT NULL`)
        .toEqual([{ article_id: edited }])
      expect(await sql`SELECT article_content_hash FROM kb_answer_references WHERE answer_id = ${shared} AND article_id IS NULL`)
        .toEqual([{ article_content_hash: 'same answer revision' }])
      expect(await sql`SELECT id FROM kb_articles_dedupe_0120 WHERE id = ${loser}`).toEqual([{ id: loser }])
      expect(await sql`SELECT id FROM kb_sources_dedupe_0120 WHERE id = ${oldSource.id}`).toEqual([oldSource])
      expect(await sql`SELECT n FROM kb_org_article_counts WHERE org_id = ${org.id}`).toEqual([{ n: 5 }])
      await expect(sql`
        INSERT INTO kb_sources (org_id, filename, file_type, size_bytes)
        VALUES (${org.id}, ${address}, 'url', 0)
      `).rejects.toMatchObject({ code: '23505' })

      // The migration assertions above use the historical schema. The current
      // purge implementation also removes tables added by later migrations.
      restore()
      restore = undefined
      await runMigrations()
      await hardPurgeOrg(org.id)
      expect(await sql`SELECT id FROM kb_articles_dedupe_0120 WHERE org_id = ${org.id}`).toEqual([])
      expect(await sql`SELECT id FROM kb_sources_dedupe_0120 WHERE org_id = ${org.id}`).toEqual([])
      expect(await sql`SELECT id FROM kb_sources_dedupe_0120 WHERE org_id = ${otherOrg.id}`).toEqual([otherDuplicate])
    } finally {
      restore?.()
      try {
        await sql.end({ timeout: 5 })
      } finally {
        try {
          await own.drop()
        } finally {
          rmSync(root, { recursive: true, force: true })
        }
      }
    }
  }, 120_000)
})
