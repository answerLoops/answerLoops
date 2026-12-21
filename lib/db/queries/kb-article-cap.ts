import { eq, sql } from 'drizzle-orm'
import { getDb } from '../drizzle'
import { forgetArticleReviewStateCounts } from './kb-list-counts-cache'
import { kbArticleEvents, kbArticles, kbOrgArticleCounts } from '../schema'
import { recordArticleEvent } from './kb-events'
import { contentHash } from '@/lib/kb/revision'
import { findExactDuplicate, findExactDuplicates } from './kb-duplicates'
import { EmbeddingModelChangedError } from '@/lib/ingest/embed-batch'

/** Thrown when an article cannot be added because the workspace is at its cap. */
export class ArticleCapReachedError extends Error {
  constructor() {
    super('Knowledge base is at its article limit')
    this.name = 'ArticleCapReachedError'
  }
}

// Either a database or an open transaction; both can run these statements.
type Executor = Pick<ReturnType<typeof getDb>, 'execute' | 'select'>

// Namespace half of the two-key advisory lock, keeping the per-org lock below
// separate from other advisory locks.
const CAP_LOCK_NAMESPACE = 0x6b62_6361 // "kbca"

/**
 * Takes the per-org article lock for the rest of the surrounding transaction:
 * the advisory lock first, then the workspace's counter row FOR UPDATE.
 * Returns the current article count (0 when the workspace has no counter row
 * yet, in which case only the advisory lock is held).
 *
 * Every transaction that adds or removes articles, directly or by deleting a
 * source or file they belong to, calls this before touching any article or
 * source row. The counter row is updated at the end of every such statement,
 * so taking it first keeps one lock order everywhere (advisory lock, counter
 * row, then sources and articles) and two writers for one workspace never wait
 * on each other in a cycle.
 */
export async function lockArticleCounter(tx: Executor, orgId: number): Promise<number> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(${CAP_LOCK_NAMESPACE}, ${orgId})`)
  const [row] = await tx
    .select({ n: kbOrgArticleCounts.n })
    .from(kbOrgArticleCounts)
    .where(eq(kbOrgArticleCounts.orgId, orgId))
    .for('update')
  return row?.n ?? 0
}

/**
 * Takes the per-org article lock (lockArticleCounter) and throws
 * ArticleCapReachedError when adding `adding` articles would take the
 * workspace past `cap`. Every path that adds a row under a cap calls this
 * inside its own transaction before inserting, so concurrent adds for one
 * workspace stay within the cap.
 */
export async function assertWithinArticleCap(tx: Executor, orgId: number, cap: number, adding = 1): Promise<void> {
  if (!Number.isInteger(adding) || adding < 1) throw new RangeError('adding must be a positive integer')
  const n = await lockArticleCounter(tx, orgId)
  if (n + adding > cap) throw new ArticleCapReachedError()
}

/**
 * How many more articles the workspace can hold under `cap`, never below 0.
 * A plain read of the counter row: no lock, so the figure can be stale by the
 * time a caller acts on it. Use assertWithinArticleCap to enforce the cap.
 */
export async function articleHeadroom(tx: Executor, orgId: number, cap: number): Promise<number> {
  const [row] = await tx
    .select({ n: kbOrgArticleCounts.n })
    .from(kbOrgArticleCounts)
    .where(eq(kbOrgArticleCounts.orgId, orgId))
  return Math.max(0, cap - (row?.n ?? 0))
}

/**
 * Insert one source-linked article only while the org is still under `cap`.
 *
 * The count and the insert run in one transaction under a per-org lock, so
 * concurrent imports for the same workspace keep the total within the cap.
 * Returns the new article id, or null when the workspace is already at the cap
 * (nothing is written in that case). File uploads and URL imports use this, so
 * the history event it writes has origin 'import' and no actor.
 *
 * An exact copy of the text already in the workspace is not added: the id of
 * the existing article comes back as `duplicateOf` and nothing is written. The
 * check runs after the per-org lock is taken, so two imports of the same text
 * at once add it once.
 */
export async function createArticleFromSourceWithinCap(
  input: {
    question: string
    answer: string
    /** The bare heading of an imported section, so a copy under another page title is caught (see findExactDuplicate). */
    sectionHeading?: string
    embedding: number[]
    model: string
    sourceId: number
    sourcePage?: number
    published?: 0 | 1
  },
  orgId: number,
  cap: number,
): Promise<{ id: number } | { duplicateOf: number } | null> {
  const result = await getDb().transaction(async (tx) => {
    try {
      await assertWithinArticleCap(tx, orgId, cap)
    } catch (err) {
      if (err instanceof ArticleCapReachedError) return null
      throw err
    }

    const duplicateOf = await findExactDuplicate(tx, orgId, input.question, input.answer, { sectionHeading: input.sectionHeading })
    if (duplicateOf !== null) return { duplicateOf }

    const [created] = await tx
      .insert(kbArticles)
      .values({
        orgId,
        question: input.question,
        answer: input.answer,
        embedding: JSON.stringify(input.embedding),
        embeddingVec: input.embedding,
        model: input.model,
        sourceId: input.sourceId,
        sourcePage: input.sourcePage ?? null,
        ...(input.published !== undefined && { published: input.published }),
      })
      .returning({ id: kbArticles.id })
    await recordArticleEvent(tx, {
      orgId,
      articleId: created.id,
      type: 'created',
      origin: 'import',
      contentHash: contentHash(input.question, input.answer),
    })
    return created
  })
  // Only a new row changes the counts; a cap refusal or a duplicate writes nothing.
  if (result && 'id' in result) forgetArticleReviewStateCounts(orgId)
  return result
}

const HELD_FOR_REVIEW_NOTE = 'Held for review because part of this section reads like instructions.'
const INSERT_ROWS_PER_STATEMENT = 100

type WriteExecutor = Pick<ReturnType<typeof getDb>, 'execute' | 'select' | 'insert'>

/**
 * Add several source-linked articles in the caller's transaction, all or none.
 *
 * The per-workspace lock is taken first. Sections whose exact text is already
 * in the workspace, or repeated earlier in `rows`, are left out and counted as
 * duplicates. When the rest would take the workspace past `cap`, nothing is
 * written and `{ overCap: true }` comes back, so the caller can roll back the
 * page it was importing. A row marked `heldForReview` is stored unpublished and
 * waiting for review, so it is never offered as an answer until someone
 * approves it. Callers clear the review counts cache after the commit.
 */
export async function createArticlesFromSourceWithinCap(
  tx: WriteExecutor,
  rows: {
    question: string
    answer: string
    sectionHeading?: string
    embedding: number[]
    model: string
    heldForReview?: boolean
  }[],
  orgId: number,
  sourceId: number,
  cap: number,
): Promise<{ created: number; duplicates: number } | { overCap: true }> {
  const current = await lockArticleCounter(tx, orgId)
  if (rows.length === 0) return { created: 0, duplicates: 0 }

  const matches = await findExactDuplicates(
    tx,
    orgId,
    rows.map((r) => ({ question: r.question, answer: r.answer, sectionHeading: r.sectionHeading })),
  )
  const seen = new Set<string>()
  const fresh = rows.filter((row, i) => {
    if (matches[i] != null) return false
    const key = contentHash(row.question, row.answer)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
  if (current + fresh.length > cap) return { overCap: true }

  const heldAt = new Date().toISOString()
  for (let start = 0; start < fresh.length; start += INSERT_ROWS_PER_STATEMENT) {
    const batch = fresh.slice(start, start + INSERT_ROWS_PER_STATEMENT)
    const inserted = await tx
      .insert(kbArticles)
      .values(
        batch.map((row) => ({
          orgId,
          question: row.question,
          answer: row.answer,
          embedding: JSON.stringify(row.embedding),
          embeddingVec: row.embedding,
          model: row.model,
          sourceId,
          ...(row.heldForReview && {
            published: 0,
            reviewState: 'needs_review',
            reviewStateAt: heldAt,
            reviewNote: HELD_FOR_REVIEW_NOTE,
          }),
        })),
      )
      .returning({ id: kbArticles.id })
    await tx.insert(kbArticleEvents).values(
      batch.flatMap((row, i) => {
        const base = { orgId, articleId: inserted[i].id, origin: 'import', contentHash: contentHash(row.question, row.answer) }
        return row.heldForReview
          ? [{ ...base, type: 'created' }, { ...base, type: 'auto_flagged_for_review' }]
          : [{ ...base, type: 'created' }]
      }),
    )
  }
  return { created: fresh.length, duplicates: rows.length - fresh.length }
}

/**
 * Inside the transaction that saves embedded articles, confirm the workspace
 * still uses the model that produced the vectors. The workspace row is held
 * for the rest of the transaction, so a model switch cannot slip in between
 * this check and the commit. A workspace with no pinned model accepts any.
 */
export async function assertEmbeddingModelPinned(tx: WriteExecutor, orgId: number, model: string): Promise<void> {
  const [row] = (await tx.execute(sql`SELECT embedding_model_in_use AS pinned FROM orgs WHERE id = ${orgId} FOR SHARE`)) as unknown as {
    pinned: string | null
  }[]
  if (row?.pinned != null && row.pinned !== model) throw new EmbeddingModelChangedError()
}
