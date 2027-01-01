import { eq, and, desc, sql, or, ilike, isNotNull, ne, notInArray } from 'drizzle-orm'
import type { SQL, SQLWrapper } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import { getDb } from '../drizzle'
import { forgetArticleReviewStateCounts } from './kb-list-counts-cache'
import { kbArticles, kbOrgArticleCounts, tickets, users } from '../schema'
import { assertWithinArticleCap, lockArticleCounter } from './kb-article-cap'
import { recordArticleEvent } from './kb-events'
import { contentHash } from '@/lib/kb/revision'
import { dropExactDuplicates } from '@/lib/kb/duplicates'
import { escapeLike } from '@/lib/db/like'
import { DuplicateArticleError, findExactDuplicate } from './kb-duplicates'
import { toVerification, VERIFICATION_NOTE_MAX } from '@/lib/kb/verification'
import { relatedDocsChange } from '@/lib/kb/docs-change'
import type { ArticleReview, ArticleReviewState, KBArticle, KBSearchResult, PriorAnswer, WidgetKBContext } from '@/types'
import { KB_MATCH_THRESHOLD, KB_NEAR_MISS_FLOOR, chooseWidgetContext } from '@/lib/kb/widget-context'
import { ANSWER_CONTEXT_ARTICLES } from '@/lib/kb/answer-context'

// Defined with the widget's choice of articles (lib/kb/widget-context.ts);
// re-exported here for the callers that search through this module.
export { KB_MATCH_THRESHOLD, KB_NEAR_MISS_FLOOR }

// Candidates the HNSW index examines per query. The default (40) can return
// fewer rows than asked for once the org/published/model filters discard
// most of the nearest neighbours, so it is raised for the duration of the scan.
const HNSW_EF_SEARCH = 200
const HNSW_MAX_SCAN_TUPLES = 100000
const HNSW_SCAN_MEM_MULTIPLIER = 2

/**
 * Article fields returned to readers and mutation callers. Embedding data is
 * used for retrieval and writes without being returned in the article row.
 */
export const kbArticleListColumns = {
  id: kbArticles.id,
  orgId: kbArticles.orgId,
  question: kbArticles.question,
  answer: kbArticles.answer,
  model: kbArticles.model,
  modelNext: kbArticles.modelNext,
  sourceTicketId: kbArticles.sourceTicketId,
  sourceId: kbArticles.sourceId,
  sourcePage: kbArticles.sourcePage,
  sourceFileId: kbArticles.sourceFileId,
  sourceDocId: kbArticles.sourceDocId,
  published: kbArticles.published,
  createdBy: kbArticles.createdBy,
  verifiedAt: kbArticles.verifiedAt,
  verifiedBy: kbArticles.verifiedBy,
  verifiedContentHash: kbArticles.verifiedContentHash,
  verificationNote: kbArticles.verificationNote,
  docsChangedAt: kbArticles.docsChangedAt,
  docsChangedSource: kbArticles.docsChangedSource,
  reviewState: kbArticles.reviewState,
  reviewStateAt: kbArticles.reviewStateAt,
  reviewStateBy: kbArticles.reviewStateBy,
  reviewNote: kbArticles.reviewNote,
  supersededByArticleId: kbArticles.supersededByArticleId,
  supersededByUrl: kbArticles.supersededByUrl,
  createdAt: kbArticles.createdAt,
  updatedAt: kbArticles.updatedAt,
  sortAt: kbArticles.sortAt,
}

type ArticleListRow = Omit<
  typeof kbArticles.$inferSelect,
  'embedding' | 'embeddingVec' | 'embeddingNext' | 'embeddingVecNext'
>

function toArticle(row: ArticleListRow): KBArticle {
  return {
    id: row.id,
    question: row.question,
    answer: row.answer,
    source_ticket_id: row.sourceTicketId ?? null,
    source_ticket_number: null,
    source_id: row.sourceId ?? null,
    source_page: row.sourcePage ?? null,
    published: row.published as 0 | 1,
    created_at: row.createdAt,
    updated_at: row.updatedAt,
  }
}

export async function createArticle(
  input: {
    question: string
    answer: string
    embedding: number[]
    model: string
    sourceTicketId?: number
    // The signed-in user adding the article. Stored on a new row only; refreshing
    // an existing ticket article keeps whoever added it first. It is also the
    // actor on the history event this writes.
    createdBy?: number
  },
  orgId: number,
  // When given, a new row is added only while the workspace is under this many
  // articles (ArticleCapReachedError otherwise). Refreshing an article that
  // already exists for the ticket adds no row, so it is never refused.
  cap?: number,
  // When true, a new row is refused with DuplicateArticleError if the workspace
  // already holds the exact same question and answer. Refreshing an article for
  // the same ticket is unaffected.
  rejectExactDuplicate = false
): Promise<KBArticle> {
  // The article and its history event commit together, so a failed write never
  // leaves a history entry behind.
  const article = await getDb().transaction(async (tx) => {
    if (input.sourceTicketId != null) {
      const [existing] = await tx
        .select({ id: kbArticles.id, question: kbArticles.question, answer: kbArticles.answer })
        .from(kbArticles)
        .where(and(eq(kbArticles.sourceTicketId, input.sourceTicketId), eq(kbArticles.orgId, orgId)))
        .limit(1)

      if (existing) {
        await tx
          .update(kbArticles)
          .set({
            question: input.question,
            answer: input.answer,
            embedding: JSON.stringify(input.embedding),
            embeddingVec: input.embedding,
            model: input.model,
            // A fresh vector supersedes anything the re-embed job staged from
            // the old text (lib/kb/embedding-migration.ts).
            embeddingNext: null,
            embeddingVecNext: null,
            modelNext: null,
            published: 1,
            updatedAt: new Date().toISOString(),
          })
          .where(eq(kbArticles.id, existing.id))

        // Only a change to the words is an edit. Refreshing with identical text
        // re-embeds the article but adds nothing to its history.
        const hash = contentHash(input.question, input.answer)
        if (hash !== contentHash(existing.question, existing.answer)) {
          await recordArticleEvent(tx, {
            orgId,
            articleId: existing.id,
            type: 'edited',
            actorUserId: input.createdBy ?? null,
            origin: 'ticket_promotion',
            sourceTicketId: input.sourceTicketId,
            contentHash: hash,
          })
        }
        const [row] = await tx.select(kbArticleListColumns).from(kbArticles).where(eq(kbArticles.id, existing.id)).limit(1)
        return toArticle(row)
      }
    }

    // The workspace's article lock comes before the insert, as in every other
    // article write (see lockArticleCounter); with a cap it also checks it.
    if (cap !== undefined) await assertWithinArticleCap(tx, orgId, cap)
    else await lockArticleCounter(tx, orgId)
    if (rejectExactDuplicate) {
      const duplicateOf = await findExactDuplicate(tx, orgId, input.question, input.answer)
      if (duplicateOf !== null) throw new DuplicateArticleError(duplicateOf)
    }

    const [row] = await tx
      .insert(kbArticles)
      .values({
        orgId,
        question: input.question,
        answer: input.answer,
        embedding: JSON.stringify(input.embedding),
        embeddingVec: input.embedding,
        model: input.model,
        sourceTicketId: input.sourceTicketId ?? null,
        createdBy: input.createdBy ?? null,
      })
      .returning(kbArticleListColumns)

    // An article written from a ticket (promoted, or added from the Knowledge
    // Gaps page) is a promotion; one written from scratch is created by hand.
    const fromTicket = input.sourceTicketId != null
    await recordArticleEvent(tx, {
      orgId,
      articleId: row.id,
      type: fromTicket ? 'promoted' : 'created',
      actorUserId: input.createdBy ?? null,
      origin: fromTicket ? 'ticket_promotion' : 'manual',
      sourceTicketId: input.sourceTicketId ?? null,
      contentHash: contentHash(input.question, input.answer),
    })
    return toArticle(row)
  })
  forgetArticleReviewStateCounts(orgId)
  return article
}

export async function countArticles(orgId: number): Promise<number> {
  const [row] = await getDb()
    .select({ n: kbOrgArticleCounts.n })
    .from(kbOrgArticleCounts)
    .where(eq(kbOrgArticleCounts.orgId, orgId))
  return row?.n ?? 0
}

/** Whether AI Chat has any published knowledge to draw from. */
export async function hasPublishedArticles(orgId: number): Promise<boolean> {
  const [article] = await getDb()
    .select({ id: kbArticles.id })
    .from(kbArticles)
    .where(and(eq(kbArticles.orgId, orgId), eq(kbArticles.published, 1), ne(kbArticles.reviewState, 'superseded')))
    .limit(1)
  return Boolean(article)
}

export async function getArticleBySourceTicket(ticketId: number, orgId: number): Promise<KBArticle | null> {
  const [row] = await getDb()
    .select(kbArticleListColumns)
    .from(kbArticles)
    .where(and(eq(kbArticles.sourceTicketId, ticketId), eq(kbArticles.orgId, orgId)))
    .limit(1)
  return row ? toArticle(row) : null
}

// The person who set an article's review state, and the article that replaced
// it, joined under their own names so they do not collide with the verifier
// and the article itself.
const reviewer = alias(users, 'reviewer')
const replacementArticle = alias(kbArticles, 'replacement_article')

/**
 * The list sort key: sort_at, with rows that have none counted as 1970-01-01.
 * Same expression as the list index (idx_kb_articles_org_sort, migration 0114),
 * so ordering and paging can walk that index.
 */
export const ARTICLE_SORT_KEY = sql`COALESCE(${kbArticles.sortAt}, '1970-01-01T00:00:00Z'::timestamptz)`

/**
 * The article list select for one workspace, before any where, order or limit:
 * the list columns plus the source ticket's user-facing number, the verifier,
 * the reviewer and the replacement article's question. Dynamic, so callers add
 * their own where, order and limit. Map each row with toListedArticle.
 */
export function listedArticlesQuery(orgId: number) {
  // Joined so the UI can link to the source ticket's user-facing number
  // (tickets.org_ticket_number) rather than the internal DB id.
  return getDb()
    .select({
      article: kbArticleListColumns,
      sourceTicketNumber: tickets.orgTicketNumber,
      verifierName: users.name,
      verifierEmail: users.email,
      reviewerName: reviewer.name,
      reviewerEmail: reviewer.email,
      replacementQuestion: replacementArticle.question,
      // The row's sort key as UTC text with microseconds, so a page cursor
      // carries the exact value the database compares on.
      sortKey: sql<string>`to_char(${ARTICLE_SORT_KEY} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
    })
    .from(kbArticles)
    .leftJoin(tickets, eq(tickets.id, kbArticles.sourceTicketId))
    .leftJoin(users, eq(users.id, kbArticles.verifiedBy))
    .leftJoin(reviewer, eq(reviewer.id, kbArticles.reviewStateBy))
    .leftJoin(
      replacementArticle,
      and(eq(replacementArticle.id, kbArticles.supersededByArticleId), eq(replacementArticle.orgId, orgId))
    )
    .$dynamic()
}

/** A row of listedArticlesQuery as the article the dashboard shows. */
export function toListedArticle(r: Awaited<ReturnType<typeof listedArticlesQuery>>[number]): KBArticle {
  return {
    ...toArticle(r.article),
    source_ticket_number: r.sourceTicketNumber ?? null,
    verification: toVerification(r.article, r.verifierName ?? r.verifierEmail ?? null),
    related_docs_changed: relatedDocsChange(r.article),
    review: toReview(r.article, r.reviewerName ?? r.reviewerEmail ?? null, r.replacementQuestion ?? null),
  }
}

/** The review facts the dashboard shows for one article. */
function toReview(
  row: ArticleListRow,
  reviewerName: string | null,
  replacementQuestion: string | null
): ArticleReview {
  const state = row.reviewState as ArticleReviewState
  let replacement: ArticleReview['replacement'] = null
  if (state === 'superseded') {
    if (row.supersededByUrl) replacement = { kind: 'url', url: row.supersededByUrl }
    else if (row.supersededByArticleId != null && replacementQuestion != null) {
      replacement = { kind: 'article', article_id: row.supersededByArticleId, question: replacementQuestion }
    }
  }
  return {
    state,
    at: row.reviewStateAt ?? null,
    by_name: row.reviewStateBy == null ? null : reviewerName,
    note: state === 'needs_review' ? (row.reviewNote ?? null) : null,
    replacement,
  }
}

/**
 * Records that a person checked an article and found its answer still correct.
 *
 * Stores who, when, an optional note, and the hash of the question and answer
 * as they are right now, then appends a 'verified' event, all in one
 * transaction. The row is locked while it is read, so a concurrent edit cannot
 * slip in between reading the text and hashing it: what is recorded is exactly
 * what the verifier saw. Scoped to the workspace; another workspace's article
 * reads as not found. Returns null in that case.
 */
export async function verifyArticle(
  input: { articleId: number; userId: number; note?: string | null },
  orgId: number
): Promise<{ verifiedAt: string; contentHash: string } | null> {
  const note = input.note?.trim().slice(0, VERIFICATION_NOTE_MAX) || null
  const verified = await getDb().transaction(async (tx) => {
    const [article] = await tx
      .select({ question: kbArticles.question, answer: kbArticles.answer })
      .from(kbArticles)
      .where(and(eq(kbArticles.id, input.articleId), eq(kbArticles.orgId, orgId)))
      .for('update')
      .limit(1)
    if (!article) return null

    const hash = contentHash(article.question, article.answer)
    const verifiedAt = new Date().toISOString()
    await tx
      .update(kbArticles)
      .set({ verifiedAt, verifiedBy: input.userId, verifiedContentHash: hash, verificationNote: note })
      .where(and(eq(kbArticles.id, input.articleId), eq(kbArticles.orgId, orgId)))
    // Checking the answer is what a needs-review flag asks for, so verifying
    // clears it, with its own history entry ahead of the verification.
    const cleared = await tx
      .update(kbArticles)
      .set({ reviewState: 'current', reviewStateAt: verifiedAt, reviewStateBy: input.userId, reviewNote: null })
      .where(
        and(eq(kbArticles.id, input.articleId), eq(kbArticles.orgId, orgId), eq(kbArticles.reviewState, 'needs_review'))
      )
      .returning({ id: kbArticles.id })
    if (cleared.length > 0) {
      await recordArticleEvent(tx, {
        orgId,
        articleId: input.articleId,
        type: 'review_flag_cleared',
        actorUserId: input.userId,
        origin: 'manual',
        contentHash: hash,
      })
    }
    await recordArticleEvent(tx, {
      orgId,
      articleId: input.articleId,
      type: 'verified',
      actorUserId: input.userId,
      origin: 'manual',
      contentHash: hash,
    })
    return { verifiedAt, contentHash: hash }
  })
  // Verifying clears a needs-review flag, which the review counts include.
  if (verified) forgetArticleReviewStateCounts(orgId)
  return verified
}

// pgvector ANN search via the embedding_vec column (see schema.ts) instead of
// loading every published article and scoring in JS — that full-table scan
// was the single most-called AI-path bottleneck in the product (search, FAQ
// answers, chat all route through this). Rows with no embedding_vec (only
// possible for legacy rows written before this column existed — a new write
// with a mismatched dimension fails at insert instead, see schema.ts) are
// excluded rather than silently scored as a zero match.
// Iterative index scans (hnsw.iterative_scan) arrived in pgvector 0.8.0.
const ITERATIVE_SCAN_MIN_VERSION = [0, 8, 0] as const

export function isIterativeScanVersion(version: string): boolean {
  const parts = version.trim().split('.').map((p) => Number.parseInt(p, 10))
  if (parts.length === 0 || parts.some((n, i) => i < 3 && !Number.isFinite(n))) return false
  for (let i = 0; i < 3; i++) {
    const have = parts[i] ?? 0
    const need = ITERATIVE_SCAN_MIN_VERSION[i]
    if (have !== need) return have > need
  }
  return true
}

let iterativeScanSupport: Promise<boolean> | null = null

/**
 * Whether the connected pgvector build supports iterative scans. Looked up once
 * per process; a failed lookup counts as unsupported so search keeps working
 * with the index's default behaviour.
 */
function supportsIterativeScan(): Promise<boolean> {
  iterativeScanSupport ??= (async () => {
    try {
      const res = (await getDb().execute(
        sql`select extversion from pg_extension where extname = 'vector'`
      )) as unknown as { rows?: Array<{ extversion?: string }> } | Array<{ extversion?: string }>
      const rows = Array.isArray(res) ? res : (res.rows ?? [])
      const version = rows[0]?.extversion
      return typeof version === 'string' && isIterativeScanVersion(version)
    } catch {
      return false
    }
  })()
  return iterativeScanSupport
}

/** Test hook: forget the cached pgvector capability lookup. */
export function resetIterativeScanSupportCache(): void {
  iterativeScanSupport = null
}

// How many times `limit` candidates searchArticles reads before dropping exact copies.
const DUPLICATE_OVERFETCH = 3

// A workspace with no more articles than this is cheap to scan exactly, so a
// search the index answers with too few rows is repeated as an exact scan.
export const EXACT_SEARCH_MAX_ARTICLES = 10_000

// Most results one document may contribute to a search, so a single long page
// cannot fill every slot and push out other articles. A document is one page or
// file within a source (see searchDocument), so a Notion workspace or a
// repository, each synced as one source, still gives results from many pages.
// A Notion or repository article that records no page or file (written before
// migration 0118, or before the repository's files were recorded) cannot be
// told apart from the rest of its source, so it is not limited at all (see
// ownSearchDocument).
export const MAX_RESULTS_PER_DOCUMENT = 2

// Most looks at the index one search takes. A look after the first leaves out
// the rows already read and the documents that already hold
// MAX_RESULTS_PER_DOCUMENT results, so it only reads rows that can still be
// used. In a workspace too large for the exact scan, one long page can hold
// every candidate of a single look.
export const MAX_SEARCH_ROUNDS = 4

/**
 * Whether an article is a document of its own for MAX_RESULTS_PER_DOCUMENT: it
 * belongs to a Notion or repository source but records no file, discussion or
 * Notion page. Grouping such rows by the columns alone would make the whole
 * workspace or repository one document, so each is counted on its own, which
 * leaves it unlimited, as before the limit existed. Uploaded files and imported
 * web pages are not affected: each of those sources is one document.
 *
 * Written out in full: a query on one table renders drizzle's columns without
 * the table name, and inside this subquery an unqualified column could be
 * read from kb_sources instead of the article.
 */
const ownSearchDocument = sql<boolean>`("kb_articles"."source_file_id" IS NULL AND "kb_articles"."source_page" IS NULL AND "kb_articles"."source_doc_id" IS NULL AND EXISTS (SELECT 1 FROM kb_sources own_source WHERE own_source.id = "kb_articles"."source_id" AND own_source.file_type IN ('notion', 'github')))`

type ArticleSearchRow = { article: ArticleListRow; distance: number | string; ownDocument: boolean }

type DocumentColumns = Pick<ArticleListRow, 'id' | 'sourceId' | 'sourceFileId' | 'sourcePage' | 'sourceDocId'>

/**
 * The document an article came from, for MAX_RESULTS_PER_DOCUMENT: its source,
 * and within it the repository file, the GitHub discussion or the Notion page.
 * A source with none of these, such as an uploaded file or an imported web
 * page, is one document. An article that is a document of its own
 * (`ownDocument`) is keyed by its id. Null for an article with no source, which
 * is never limited.
 */
function searchDocument(a: DocumentColumns, ownDocument: boolean): string | null {
  if (a.sourceId === null) return null
  if (ownDocument) return JSON.stringify([a.sourceId, 'article', a.id])
  return JSON.stringify([a.sourceId, a.sourceFileId, a.sourcePage, a.sourceDocId])
}

/**
 * Keeps at most MAX_RESULTS_PER_DOCUMENT items for each document, in the order
 * given (best score first). An item with no document is never limited.
 */
function limitPerDocument<T>(items: readonly T[], documentOf: (item: T) => string | null): T[] {
  const counts = new Map<string, number>()
  return items.filter((item) => {
    const doc = documentOf(item)
    if (doc === null) return true
    const n = counts.get(doc) ?? 0
    if (n >= MAX_RESULTS_PER_DOCUMENT) return false
    counts.set(doc, n + 1)
    return true
  })
}

/**
 * The filters for a later look at the index: no row already read, and no row
 * from a document that already holds its MAX_RESULTS_PER_DOCUMENT places in
 * `results`, since such a row would be dropped anyway.
 */
function laterLookFilters(read: readonly ArticleSearchRow[], results: readonly KBSearchResult[]): SQL[] {
  const byId = new Map(read.map((r) => [r.article.id, r]))
  const counts = new Map<string, { n: number; article: DocumentColumns }>()
  for (const r of results) {
    const row = byId.get(r.id)
    const doc = row === undefined ? null : searchDocument(row.article, row.ownDocument)
    if (row === undefined || doc === null) continue
    const entry = counts.get(doc) ?? { n: 0, article: row.article }
    entry.n++
    counts.set(doc, entry)
  }
  // A document of its own holds one article, so it is never full here.
  const full = [...counts.values()].filter((e) => e.n >= MAX_RESULTS_PER_DOCUMENT).map((e) => e.article)
  const filters: SQL[] = [notInArray(kbArticles.id, read.map((r) => r.article.id))]
  if (full.length > 0) {
    const inFullDocument = or(
      ...full.map(
        (a) =>
          sql`(${kbArticles.sourceId} = ${a.sourceId} AND ${kbArticles.sourceFileId} IS NOT DISTINCT FROM ${a.sourceFileId}::integer AND ${kbArticles.sourcePage} IS NOT DISTINCT FROM ${a.sourcePage}::integer AND ${kbArticles.sourceDocId} IS NOT DISTINCT FROM ${a.sourceDocId}::text)`
      )
    )!
    filters.push(sql`(${kbArticles.sourceId} IS NULL OR NOT ${inFullDocument})`)
  }
  return filters
}

/** A text column as the duplicate check sees it: whitespace collapsed, trimmed. */
function normalizedForHash(column: SQLWrapper): SQL {
  return sql`btrim(regexp_replace(${column}, '\\s+', ' ', 'g'))`
}

/**
 * The same search as the index path, read at full precision. The distance of
 * every candidate row is computed in a materialised set holding only the id,
 * the distance and the columns that name its document, and the nearest of those
 * are joined back to kb_articles for the list columns. Exact copies are dropped
 * (the nearest copy stays, as in searchArticles) and then the per-document
 * limit is applied, both before the row limit, so a document with many close
 * rows cannot use up the rows other documents need. The filters and the
 * distance bar match searchArticles; the distance is computed at full
 * precision, so a score can differ slightly from the index path's.
 */
async function exactSearchRows(
  vector: number[],
  limit: number,
  orgId: number,
  maxDistance: number
): Promise<ArticleSearchRow[]> {
  const literal = `[${vector.join(',')}]`
  const keys = Object.keys(kbArticleListColumns) as Array<keyof typeof kbArticleListColumns>
  const columns = sql.join(
    keys.map((k) => sql`${kbArticleListColumns[k]} as ${sql.identifier(k)}`),
    sql`, `
  )
  const res = (await getDb().execute(sql`
    WITH c AS MATERIALIZED (
      SELECT ${kbArticles.id} AS match_id, (${kbArticles.embeddingVec} <=> ${literal}::vector) AS match_distance,
        ${kbArticles.sourceId} AS match_source, ${kbArticles.sourceFileId} AS match_file, ${kbArticles.sourcePage} AS match_page,
        ${kbArticles.sourceDocId} AS match_doc, CASE WHEN ${ownSearchDocument} THEN ${kbArticles.id} END AS match_own
      FROM ${kbArticles}
      WHERE ${kbArticles.orgId} = ${orgId}
        AND ${kbArticles.published} = 1
        AND ${kbArticles.reviewState} <> 'superseded'
        AND ${kbArticles.model} = (SELECT embedding_model_in_use FROM orgs WHERE id = ${orgId})
        AND ${kbArticles.embeddingVec} IS NOT NULL
    ),
    matched AS (
      SELECT match_id, match_distance, match_source, match_file, match_page, match_doc, match_own,
        row_number() OVER (
          PARTITION BY md5(${normalizedForHash(kbArticles.question)}), md5(${normalizedForHash(kbArticles.answer)})
          ORDER BY match_distance, match_id
        ) AS copy_rank
      FROM c
      JOIN ${kbArticles} ON ${kbArticles.id} = c.match_id
      WHERE match_distance <= ${maxDistance}
    ),
    ranked AS (
      SELECT match_id, match_distance, match_source,
        row_number() OVER (PARTITION BY match_source, match_file, match_page, match_doc, match_own ORDER BY match_distance, match_id) AS document_rank
      FROM matched
      WHERE copy_rank = 1
    ),
    nearest AS (
      SELECT match_id, match_distance
      FROM ranked
      WHERE match_source IS NULL OR document_rank <= ${MAX_RESULTS_PER_DOCUMENT}
      ORDER BY match_distance, match_id
      LIMIT ${limit * DUPLICATE_OVERFETCH}
    )
    SELECT ${columns}, nearest.match_distance AS distance, ${ownSearchDocument} AS own_document
    FROM nearest
    JOIN ${kbArticles} ON ${kbArticles.id} = nearest.match_id
    ORDER BY nearest.match_distance, nearest.match_id
  `)) as unknown as { rows?: Array<Record<string, unknown>> } | Array<Record<string, unknown>>
  const rows = Array.isArray(res) ? res : (res.rows ?? [])
  return rows.map((r) => {
    const { distance, own_document: ownDocument, ...article } = r
    return { article: article as unknown as ArticleListRow, distance: distance as number | string, ownDocument: ownDocument === true }
  })
}

/**
 * Which of a workspace's articles an answer may draw on. searchArticles filters
 * with it, and setup reads it to tell whether the workspace can answer yet
 * (lib/db/queries/kb-readiness.ts), so the two can't disagree.
 */
export function answerableArticle(orgId: number): SQL[] {
  return [
    eq(kbArticles.published, 1),
    eq(kbArticles.orgId, orgId),
    ne(kbArticles.reviewState, 'superseded'),
    isNotNull(kbArticles.embeddingVec),
    // Only rows on the workspace's pinned embedding model: a row from any
    // other model is skipped until the re-embed job moves it, so two
    // models never meet in one similarity score (lib/ai/embedding-pin.ts).
    sql`${kbArticles.model} = (SELECT embedding_model_in_use FROM orgs WHERE id = ${orgId})`,
  ]
}

// `minScore` defaults to the match bar every answer path uses. Only the
// website widget asks for less, to find near misses (getWidgetKBContext).
//
// Superseded articles are never used for answers, so they are always left out.
// The dashboard search goes through here too and shows what answers would draw
// on; the article list's Superseded filter is where the team finds them.
export async function searchArticles(
  vector: number[],
  limit = 10,
  orgId: number,
  minScore = KB_MATCH_THRESHOLD
): Promise<KBSearchResult[]> {
  // Ordering, the distance bar and the score all use the half-precision
  // expression the search index is built on (migration 0113), so the planner
  // can use that index and the bar agrees with the order. The expression has to
  // match the index definition exactly.
  const distance = sql<number>`(${kbArticles.embeddingVec}::halfvec(1536) <=> ${`[${vector.join(',')}]`}::halfvec(1536))`
  const maxDistance = 1 - minScore
  // More than asked for, so that after exact copies are dropped there are
  // still `limit` different articles to return.
  const candidates = limit * DUPLICATE_OVERFETCH

  // Exact copies score identically and sit side by side, so without dropping
  // them one article imported twice would fill every slot and push out
  // different ones; the best-ranked copy stays. Then no document keeps more
  // than MAX_RESULTS_PER_DOCUMENT rows. Both happen before the cut to `limit`
  // and before the "came back short" check below, so a page that crowded the
  // index results still sends a small workspace to the exact scan.
  const toResults = (found: readonly ArticleSearchRow[]) => {
    const documents = new Map(found.map((r) => [r.article.id, searchDocument(r.article, r.ownDocument)]))
    return limitPerDocument(
      dropExactDuplicates(
        [...found]
          .sort((a, b) => Number(a.distance) - Number(b.distance))
          .filter((r) => Number(r.distance) <= maxDistance)
          .map((r) => ({
            ...toArticle(r.article),
            score: 1 - Number(r.distance),
          }))
      ),
      (item) => documents.get(item.id) ?? null
    ).slice(0, limit)
  }

  const iterative = await supportsIterativeScan()

  const read = await getDb().transaction(async (tx) => {
    // Per-scan settings in one statement (is_local = true, so they end with the
    // transaction). strict_order keeps exact distance ordering while the index
    // keeps scanning past rows the org/published/model filters discard.
    // ef_search exists on every pgvector build with HNSW; iterative_scan only
    // on the versions detected above. The scan budget bounds how much of the
    // index one query may walk while it looks past rows the filters discard.
    await tx.execute(
      iterative
        ? sql`select set_config('hnsw.ef_search', ${String(HNSW_EF_SEARCH)}, true), set_config('hnsw.iterative_scan', 'strict_order', true), set_config('hnsw.max_scan_tuples', ${String(HNSW_MAX_SCAN_TUPLES)}, true), set_config('hnsw.scan_mem_multiplier', ${String(HNSW_SCAN_MEM_MULTIPLIER)}, true)`
        : sql`select set_config('hnsw.ef_search', ${String(HNSW_EF_SEARCH)}, true)`
    )

    // Each look asks only for the nearest `candidates` rows that clear the bar
    // and that it may use.
    const seen: ArticleSearchRow[] = []
    for (let look = 1; ; look++) {
      const found = await tx
        .select({ article: kbArticleListColumns, distance, ownDocument: ownSearchDocument })
        .from(kbArticles)
        .where(
          and(
            ...answerableArticle(orgId),
            sql`${distance} <= ${maxDistance}`,
            ...(look === 1 ? [] : laterLookFilters(seen, toResults(seen)))
          )
        )
        .orderBy(distance)
        .limit(candidates)
      seen.push(...found)
      // The index has no more rows to give.
      if (found.length < candidates) return seen
      // Otherwise the result is short only because the rows read were copies or
      // came from documents that already hold their places, so look again past them.
      if (toResults(seen).length >= limit || look >= MAX_SEARCH_ROUNDS) return seen
    }
  })

  const indexed = toResults(read)
  if (indexed.length >= limit) return indexed

  // The index can come back short for a workspace it holds few rows of. A small
  // workspace is then searched exactly. An empty one has nothing to find.
  // countArticles reads every article in the workspace (published or not), which
  // can only overstate the candidates, so a workspace over the cap never takes
  // this path.
  const total = await countArticles(orgId)
  if (total === 0 || total > EXACT_SEARCH_MAX_ARTICLES) return indexed
  return toResults(await exactSearchRows(vector, limit, orgId, maxDistance))
}

/** Literal text search. Leaves out superseded articles the same way searchArticles does. */
export async function textSearchArticles(query: string, limit = 10, orgId: number): Promise<KBArticle[]> {
  const pattern = `%${escapeLike(query)}%`
  const rows = await getDb()
    .select(kbArticleListColumns)
    .from(kbArticles)
    .where(
      and(
        eq(kbArticles.published, 1),
        eq(kbArticles.orgId, orgId),
        ne(kbArticles.reviewState, 'superseded'),
        or(ilike(kbArticles.question, pattern), ilike(kbArticles.answer, pattern))
      )
    )
    .orderBy(desc(kbArticles.updatedAt))
    .limit(limit)
  return rows.map(toArticle)
}

/**
 * Adds one article made by a source sync (the GitHub and Notion importers). Its
 * history event is an automated one: origin 'sync', no actor. File and URL
 * imports go through createArticleFromSourceWithinCap, which records 'import'.
 */
export async function createArticleFromSource(
  input: {
    question: string
    answer: string
    embedding: number[]
    model: string
    sourceId: number
    sourcePage?: number
    // The Notion page the article came from (the Notion importer only).
    sourceDocId?: string
    // Only the Notion importer passes this (0). Omitted everywhere else, so
    // the column default (1) applies and every other source stays published.
    published?: 0 | 1
  },
  orgId: number
): Promise<KBArticle> {
  const article = await getDb().transaction(async (tx) => {
    // The workspace's article lock comes first, as in every other article
    // write (see lockArticleCounter).
    await lockArticleCounter(tx, orgId)
    const [row] = await tx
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
        sourceDocId: input.sourceDocId ?? null,
        ...(input.published !== undefined && { published: input.published }),
      })
      .returning(kbArticleListColumns)
    await recordArticleEvent(tx, {
      orgId,
      articleId: row.id,
      type: 'created',
      origin: 'sync',
      contentHash: contentHash(input.question, input.answer),
    })
    return toArticle(row)
  })
  forgetArticleReviewStateCounts(orgId)
  return article
}

export async function countArticlesForSource(sourceId: number, orgId: number): Promise<number> {
  const [row] = await getDb()
    .select({ n: sql<number>`COUNT(*)::int` })
    .from(kbArticles)
    .where(and(eq(kbArticles.sourceId, sourceId), eq(kbArticles.orgId, orgId)))
  return row?.n ?? 0
}

export async function getArticleBySourceAndPage(sourceId: number, sourcePage: number, orgId: number): Promise<KBArticle | null> {
  const [row] = await getDb()
    .select(kbArticleListColumns)
    .from(kbArticles)
    .where(and(eq(kbArticles.sourceId, sourceId), eq(kbArticles.sourcePage, sourcePage), eq(kbArticles.orgId, orgId)))
    .limit(1)
  return row ? toArticle(row) : null
}

export async function upsertArticleFromSource(
  input: {
    question: string
    answer: string
    embedding: number[]
    model: string
    sourceId: number
    sourcePage: number
  },
  orgId: number
): Promise<KBArticle> {
  const existing = await getArticleBySourceAndPage(input.sourceId, input.sourcePage, orgId)
  if (existing) {
    const article = await getDb().transaction(async (tx) => {
      const [row] = await tx
        .update(kbArticles)
        .set({
          question: input.question,
          answer: input.answer,
          embedding: JSON.stringify(input.embedding),
          embeddingVec: input.embedding,
          model: input.model,
          // A fresh vector supersedes anything the re-embed job staged from
          // the old text (lib/kb/embedding-migration.ts).
          embeddingNext: null,
          embeddingVecNext: null,
          modelNext: null,
          published: 1,
          updatedAt: new Date().toISOString(),
        })
        .where(eq(kbArticles.id, existing.id))
        .returning(kbArticleListColumns)

      // A sync rewrites every page it visits, most of them unchanged. Only a
      // change to the words is recorded, as an automated edit with no actor.
      const hash = contentHash(input.question, input.answer)
      if (hash !== contentHash(existing.question, existing.answer)) {
        await recordArticleEvent(tx, {
          orgId,
          articleId: existing.id,
          type: 'edited',
          origin: 'sync',
          contentHash: hash,
        })
      }
      return toArticle(row)
    })
    forgetArticleReviewStateCounts(orgId)
    return article
  }
  return createArticleFromSource(input, orgId)
}

// Each article delete takes the workspace's article lock first, in the same
// order as every other article write (see lockArticleCounter).

export async function deleteArticleBySourceAndPage(sourceId: number, sourcePage: number, orgId: number): Promise<void> {
  await getDb().transaction(async (tx) => {
    await lockArticleCounter(tx, orgId)
    await tx
      .delete(kbArticles)
      .where(and(eq(kbArticles.sourceId, sourceId), eq(kbArticles.sourcePage, sourcePage), eq(kbArticles.orgId, orgId)))
  })
  forgetArticleReviewStateCounts(orgId)
}

export async function deleteArticle(id: number, orgId: number): Promise<void> {
  await getDb().transaction(async (tx) => {
    await lockArticleCounter(tx, orgId)
    await tx
      .delete(kbArticles)
      .where(and(eq(kbArticles.id, id), eq(kbArticles.orgId, orgId)))
  })
  forgetArticleReviewStateCounts(orgId)
}

export async function getKBContext(vector: number[], k = ANSWER_CONTEXT_ARTICLES, orgId: number): Promise<PriorAnswer[]> {
  const results = await searchArticles(vector, k, orgId)
  return results.map((a) => ({ summary: a.question, answer: a.answer, articleId: a.id }))
}

/**
 * The website widget's lookup: the articles it would hand the assistant for a
 * question, with scores, and whether any cleared the match bar (strong
 * matches) or these are near misses (lib/kb/widget-context.ts). The Knowledge
 * coverage tester calls this too, so it shows exactly what the widget sees.
 */
export async function widgetLookup(vector: number[], k: number, orgId: number): Promise<{ results: KBSearchResult[]; matched: boolean }> {
  return chooseWidgetContext(await searchArticles(vector, k, orgId, KB_NEAR_MISS_FLOOR))
}

/** Knowledge-base context for the website widget, from widgetLookup. */
export async function getWidgetKBContext(vector: number[], k: number, orgId: number): Promise<WidgetKBContext> {
  const { results, matched } = await widgetLookup(vector, k, orgId)
  return {
    articles: results.map((a) => ({ summary: a.question, answer: a.answer, articleId: a.id })),
    matched,
  }
}
