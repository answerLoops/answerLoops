import { eq, ne, lt, and, desc, sql, inArray, notExists } from 'drizzle-orm'
import { getDb } from '../drizzle'
import { forgetArticleReviewStateCounts } from './kb-list-counts-cache'
import { ArticleCapReachedError, lockArticleCounter } from './kb-article-cap'
import { kbSources, kbArticles, kbOrgArticleCounts, kbUrlPages } from '../schema'
import { articleCapForOrg } from '@/lib/kb/limits'
import { changedChunkIds, MAX_CHANGED_CHUNKS, RELATED_DOCS_SIMILARITY } from '@/lib/kb/docs-change'
import { logger } from '@/lib/logger'
import type { KBSource } from '@/types'

const MOD = 'db/kb-sources'

function toSource(row: typeof kbSources.$inferSelect): KBSource {
  return {
    id: row.id,
    org_id: row.orgId,
    filename: row.filename,
    file_type: row.fileType,
    size_bytes: row.sizeBytes,
    chunk_count: row.chunkCount,
    published: row.published as 0 | 1,
    created_at: row.createdAt,
    updated_at: row.updatedAt,
  }
}

export async function createKBSource(input: {
  orgId: number
  filename: string
  fileType: string
  sizeBytes: number
  // Omitted by every importer except Notion — the column default (1) then
  // applies, so existing behaviour is unchanged.
  published?: 0 | 1
}): Promise<KBSource> {
  const [row] = await getDb()
    .insert(kbSources)
    .values({
      orgId: input.orgId,
      filename: input.filename,
      fileType: input.fileType,
      sizeBytes: input.sizeBytes,
      chunkCount: 0,
      ...(input.published !== undefined && { published: input.published }),
    })
    .returning()
  return toSource(row)
}

/**
 * Create the source row for a page address, or find the one that already
 * exists. Two imports of the same address at once end up with one source: the
 * unique index decides, and the loser reads the winner's id with `created`
 * false so it can skip writing articles.
 */
export async function insertUrlSource(
  tx: Tx,
  input: { orgId: number; filename: string; sizeBytes: number },
): Promise<{ id: number; created: boolean }> {
  const inserted = await tx.execute<{ id: number }>(sql`
    INSERT INTO kb_sources (org_id, filename, file_type, size_bytes, chunk_count)
    VALUES (${input.orgId}, ${input.filename}, 'url', ${input.sizeBytes}, 0)
    ON CONFLICT (org_id, filename) WHERE file_type = 'url' DO NOTHING
    RETURNING id
  `)
  if (inserted[0]) return { id: inserted[0].id, created: true }
  const [existing] = await tx
    .select({ id: kbSources.id })
    .from(kbSources)
    .where(and(eq(kbSources.orgId, input.orgId), eq(kbSources.filename, input.filename), eq(kbSources.fileType, 'url')))
    .limit(1)
  return { id: existing.id, created: false }
}

/**
 * Flip a source's published state and every one of its chunks in lockstep.
 * `kb_articles.published` is what retrieval filters on; `kb_sources.published`
 * is what the UI shows and toggles. Both writes are org-scoped.
 */
export async function setKBSourcePublished(
  sourceId: number,
  orgId: number,
  published: 0 | 1
): Promise<void> {
  const db = getDb()
  const ts = new Date().toISOString()
  await db
    .update(kbSources)
    .set({ published, updatedAt: ts })
    .where(and(eq(kbSources.id, sourceId), eq(kbSources.orgId, orgId)))
  await db
    .update(kbArticles)
    .set({ published, updatedAt: ts })
    .where(and(eq(kbArticles.sourceId, sourceId), eq(kbArticles.orgId, orgId)))
  forgetArticleReviewStateCounts(orgId)
}

export async function updateKBSourceChunkCount(id: number, chunkCount: number): Promise<void> {
  await getDb()
    .update(kbSources)
    .set({ chunkCount, updatedAt: new Date().toISOString() })
    .where(eq(kbSources.id, id))
}

/** Set a source's chunk count inside the transaction that wrote its articles. */
export async function setSourceChunkCount(tx: Tx, sourceId: number, chunkCount: number): Promise<void> {
  await tx.update(kbSources).set({ chunkCount, updatedAt: new Date().toISOString() }).where(eq(kbSources.id, sourceId))
}

export async function getKBSourceByFilename(orgId: number, filename: string): Promise<KBSource | null> {
  const [row] = await getDb()
    .select()
    .from(kbSources)
    .where(and(eq(kbSources.orgId, orgId), eq(kbSources.filename, filename)))
    .limit(1)
  return row ? toSource(row) : null
}

/**
 * Which of `filenames` already exist as sources for this org, as a Set for
 * O(1) membership checks.
 *
 * Batched deliberately: site imports now discover far more URLs than they
 * scrape in one run, so the dedup pass grew from ~25 candidates to several
 * hundred. Calling getKBSourceByFilename in a loop over that list would mean
 * one round trip per discovered page — slowest on exactly the large sites
 * this discovery limit exists to serve.
 *
 * Returns an empty Set for an empty input rather than issuing a query with an
 * empty IN list, which Postgres accepts but which is pure waste.
 */
export async function getExistingSourceFilenames(
  orgId: number,
  filenames: string[]
): Promise<Set<string>> {
  if (filenames.length === 0) return new Set()

  const rows = await getDb()
    .select({ filename: kbSources.filename })
    .from(kbSources)
    .where(and(eq(kbSources.orgId, orgId), inArray(kbSources.filename, filenames)))

  return new Set(rows.map((r) => r.filename))
}

export async function getOrCreateKBSource(input: {
  orgId: number
  filename: string
  fileType: string
}): Promise<KBSource> {
  const existing = await getKBSourceByFilename(input.orgId, input.filename)
  if (existing) return existing
  return createKBSource({ ...input, sizeBytes: 0 })
}

export class InvalidCursorError extends Error {
  constructor(message = 'Invalid cursor') {
    super(message)
    this.name = 'InvalidCursorError'
  }
}

function parseSourceCursor(cursor: string): number {
  if (!/^[1-9][0-9]*$/.test(cursor)) throw new InvalidCursorError()
  const id = Number(cursor)
  if (!Number.isSafeInteger(id)) throw new InvalidCursorError()
  return id
}

/**
 * One page of an org's sources, newest id first. `cursor` is the last id of the
 * previous page as a decimal string. Fetches limit + 1 rows to learn whether
 * another page exists without a second query.
 */
export async function listKBSourcesPage(
  orgId: number,
  opts: { limit: number; cursor?: string; fileType?: string | string[] },
): Promise<{ sources: KBSource[]; nextCursor: string | null }> {
  const conditions = [eq(kbSources.orgId, orgId)]
  if (opts.cursor !== undefined) conditions.push(lt(kbSources.id, parseSourceCursor(opts.cursor)))
  if (typeof opts.fileType === 'string') {
    conditions.push(eq(kbSources.fileType, opts.fileType))
  } else if (opts.fileType !== undefined) {
    // An empty list matches nothing, like a type nobody has.
    conditions.push(inArray(kbSources.fileType, opts.fileType))
  }

  // Website page sources are represented by their site in the dashboard.
  // Filter before paging so a page of grouped rows cannot hide later sources.
  conditions.push(notExists(sql`(
    SELECT 1 FROM ${kbUrlPages}
    WHERE ${kbUrlPages.sourceId} = ${kbSources.id}
      AND ${kbUrlPages.orgId} = ${kbSources.orgId}
  )`))

  const rows = await getDb()
    .select()
    .from(kbSources)
    .where(and(...conditions))
    .orderBy(desc(kbSources.id))
    .limit(opts.limit + 1)

  const hasMore = rows.length > opts.limit
  const page = hasMore ? rows.slice(0, opts.limit) : rows
  const sources = page.map(toSource)
  return {
    sources,
    nextCursor: hasMore && sources.length > 0 ? String(sources[sources.length - 1].id) : null,
  }
}

export async function countKBSourceTotals(orgId: number): Promise<{ sources: number; chunks: number }> {
  const [row] = await getDb()
    .select({
      // Each website counts once, as a website, not once per page it imported.
      sources: sql`count(*) FILTER (WHERE NOT EXISTS (
        SELECT 1 FROM kb_url_pages p WHERE p.source_id = kb_sources.id AND p.org_id = kb_sources.org_id
      )) + (SELECT count(*) FROM kb_url_sites st WHERE st.org_id = ${orgId} AND st.status = 'active')`,
      chunks: sql`coalesce(sum(${kbSources.chunkCount}), 0)`,
    })
    .from(kbSources)
    .where(eq(kbSources.orgId, orgId))
  return { sources: Number(row?.sources ?? 0), chunks: Number(row?.chunks ?? 0) }
}

// Deleting a source removes its articles (source_id FK ON DELETE CASCADE),
// so each delete takes the workspace's article lock first, in the same order
// as every other article write (see lockArticleCounter).

export async function deleteKBSource(id: number, orgId: number): Promise<void> {
  await getDb().transaction(async (tx) => {
    await lockArticleCounter(tx, orgId)
    await tx
      .delete(kbSources)
      .where(and(eq(kbSources.id, id), eq(kbSources.orgId, orgId)))
  })
  forgetArticleReviewStateCounts(orgId)
}

export async function deleteKBSourcesByFilename(orgId: number, filename: string): Promise<void> {
  await getDb().transaction(async (tx) => {
    await lockArticleCounter(tx, orgId)
    await tx
      .delete(kbSources)
      .where(and(eq(kbSources.orgId, orgId), eq(kbSources.filename, filename)))
  })
  forgetArticleReviewStateCounts(orgId)
}

/**
 * Atomically retire an old source and promote a freshly-built one into its
 * place. Used by delete-and-recreate importers (Notion) that build the
 * replacement under a temporary filename first, so a mid-build failure leaves
 * the live source untouched instead of wiping it. Both writes share one
 * transaction: retrieval never sees a window with zero rows for `targetFilename`.
 */
export async function swapKBSource(input: {
  orgId: number
  newSourceId: number
  targetFilename: string
  published: 0 | 1
  /**
   * Flag saved resolutions whose subject matter overlaps documentation this swap
   * changed (lib/kb/docs-change.ts). Only for syncs of documentation; imports
   * of other kinds leave resolutions alone.
   */
  flagRelatedResolutions?: boolean
}): Promise<void> {
  const ts = new Date().toISOString()
  const cap = await articleCapForOrg(input.orgId)
  await getDb().transaction(async (tx) => {
    // Retiring the old source removes its articles, so the workspace's article
    // lock comes first, as in every other article write.
    await lockArticleCounter(tx, input.orgId)
    // Confirm the replacement still exists (and lock it) before retiring the
    // live source, so a missing replacement can never leave the target empty.
    const replacement = await tx
      .select({ id: kbSources.id })
      .from(kbSources)
      .where(and(eq(kbSources.id, input.newSourceId), eq(kbSources.orgId, input.orgId)))
      .for('update')
    if (replacement.length === 0) {
      throw new Error('Replacement source no longer exists; the existing source was left in place.')
    }
    // Before the old source is deleted, while both copies of the docs exist.
    if (input.flagRelatedResolutions) await flagResolutionsNearChangedDocs(tx, input, ts)
    await tx
      .delete(kbSources)
      .where(
        and(
          eq(kbSources.orgId, input.orgId),
          eq(kbSources.filename, input.targetFilename),
          ne(kbSources.id, input.newSourceId)
        )
      )
    // The counter already includes the staged articles. The delete updates it
    // to the net count, with the workspace lock still held. A failed check
    // rolls back the retirement and leaves the old source live.
    const [count] = await tx.select({ n: kbOrgArticleCounts.n })
      .from(kbOrgArticleCounts)
      .where(eq(kbOrgArticleCounts.orgId, input.orgId))
    if ((count?.n ?? 0) > cap) throw new ArticleCapReachedError()
    await tx
      .update(kbSources)
      .set({ filename: input.targetFilename, published: input.published, updatedAt: ts })
      .where(and(eq(kbSources.id, input.newSourceId), eq(kbSources.orgId, input.orgId)))
    await tx
      .update(kbArticles)
      .set({ published: input.published, updatedAt: ts })
      .where(and(eq(kbArticles.sourceId, input.newSourceId), eq(kbArticles.orgId, input.orgId)))
  })
  forgetArticleReviewStateCounts(input.orgId)
}

export type Tx = Parameters<Parameters<ReturnType<typeof getDb>['transaction']>[0]>[0]

/**
 * Marks saved resolutions (articles written from a ticket) that are close to a
 * chunk this swap adds, changes or removes, so a reviewer can re-check them.
 * Compares the replacement with the source it replaces by content, so a sync
 * that rewrote nothing flags nothing, and the first sync of a source (nothing
 * to compare against) flags nothing either.
 *
 * A failure here is logged and never fails the sync or rolls back the swap.
 */
async function flagResolutionsNearChangedDocs(
  tx: Tx,
  input: { orgId: number; newSourceId: number; targetFilename: string },
  ts: string
): Promise<void> {
  // In its own savepoint: in PostgreSQL a failed query aborts the transaction
  // it runs in, and this one must never take the swap down with it.
  let changed: number[] = []
  try {
    changed = await tx.transaction(async (sp) => {
      const columns = { id: kbArticles.id, question: kbArticles.question, answer: kbArticles.answer }
      const previous = await sp
        .select(columns)
        .from(kbArticles)
        .where(
          and(
            eq(kbArticles.orgId, input.orgId),
            inArray(
              kbArticles.sourceId,
              sp
                .select({ id: kbSources.id })
                .from(kbSources)
                .where(
                  and(
                    eq(kbSources.orgId, input.orgId),
                    eq(kbSources.filename, input.targetFilename),
                    ne(kbSources.id, input.newSourceId)
                  )
                )
            )
          )
        )
      if (previous.length === 0) return []

      const next = await sp
        .select(columns)
        .from(kbArticles)
        .where(and(eq(kbArticles.orgId, input.orgId), eq(kbArticles.sourceId, input.newSourceId)))

      return changedChunkIds(previous, next).slice(0, MAX_CHANGED_CHUNKS)
    })
  } catch (err) {
    logger.warn('could not compare docs for related resolutions', { module: MOD, orgId: input.orgId, error: err })
    return
  }
  await flagResolutionsNearChunks(tx, { orgId: input.orgId, chunkIds: changed, sourceLabel: input.targetFilename, ts })
}

/**
 * Marks saved resolutions close in meaning to any of `chunkIds` (sections a
 * docs sync added, changed or is about to remove), so a reviewer can re-check
 * them. The sections must still exist when this runs. Runs inside a
 * savepoint: a failure is logged and never fails the sync or rolls back its
 * transaction. Returns whether the marking ran.
 */
export async function flagResolutionsNearChunks(
  tx: Tx,
  input: { orgId: number; chunkIds: number[]; sourceLabel: string; ts: string }
): Promise<boolean> {
  if (input.chunkIds.length === 0) return true
  try {
    await tx.transaction(async (sp) => {
      // Only rows on the workspace's pinned embedding model, so two models never
      // meet in one similarity score (lib/ai/embedding-pin.ts). updated_at is
      // left alone: it is when the answer was last saved, not when docs moved.
      await sp.execute(sql`
        UPDATE kb_articles AS r
        SET docs_changed_at = ${input.ts}, docs_changed_source = ${input.sourceLabel}
        WHERE r.org_id = ${input.orgId}
          AND r.source_ticket_id IS NOT NULL
          AND r.embedding_vec IS NOT NULL
          AND r.model = (SELECT embedding_model_in_use FROM orgs WHERE id = ${input.orgId})
          AND EXISTS (
            SELECT 1 FROM kb_articles AS c
            WHERE c.id IN (${sql.join(input.chunkIds.map((id) => sql`${id}`), sql`, `)})
              AND c.embedding_vec IS NOT NULL
              AND c.model = r.model
              AND (c.embedding_vec <=> r.embedding_vec) <= ${1 - RELATED_DOCS_SIMILARITY}
          )
      `)
    })
    return true
  } catch (err) {
    logger.warn('could not flag resolutions near changed docs', { module: MOD, orgId: input.orgId, error: err })
    return false
  }
}
