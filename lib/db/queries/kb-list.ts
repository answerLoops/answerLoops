import { and, eq, ilike, isNotNull, ne, sql, type SQL } from 'drizzle-orm'
import { getDb } from '../drizzle'
import { escapeLike } from '../like'
import { kbArticles } from '../schema'
import type { ArticleReviewState, KBArticle } from '@/types'
import type { ArticleSortOrder } from '@/lib/kb/resolution-age'
import { REVIEW_STATES, type ReviewFilter } from '@/lib/kb/review-state'
import { ARTICLE_SORT_KEY, listedArticlesQuery, toListedArticle } from './kb'
import {
  COUNTS_MAX_ENTRIES,
  COUNTS_TTL_MS,
  countsCache,
  countsCacheKey,
  type ArticleReviewStateCounts,
} from './kb-list-counts-cache'

// Postgres integer ceiling; an id above it cannot be a real article.
export const MAX_ARTICLE_ID = 2_147_483_647
// The one shape encodeArticleCursor is given (see sortKey in kb.ts): UTC with
// microseconds. Anything else is not a cursor this server made.
const CURSOR_TIMESTAMP = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})\.\d{1,6}Z$/

/** True when every field is a real calendar and clock value, so the query cannot fail on it. */
function isRealTimestamp(text: string): boolean {
  const m = CURSOR_TIMESTAMP.exec(text)
  if (!m) return false
  const [year, month, day, hour, minute, second] = m.slice(1, 7).map(Number)
  if (year < 1 || month < 1 || month > 12 || day < 1) return false
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
  const days = month === 2 ? (leap ? 29 : 28) : [4, 6, 9, 11].includes(month) ? 30 : 31
  return day <= days && hour <= 23 && minute <= 59 && second <= 59
}

/** Thrown when a page cursor is not one encodeArticleCursor made. */
export class InvalidArticleCursorError extends Error {
  constructor() {
    super('Invalid article cursor')
    this.name = 'InvalidArticleCursorError'
  }
}

export function encodeArticleCursor(sortAt: string, id: number): string {
  return Buffer.from(`${sortAt}|${id}`, 'utf8').toString('base64')
}

/**
 * Reads a cursor made by encodeArticleCursor. Returns null for anything else,
 * so the caller can answer a bad cursor with an error rather than treating it
 * as no cursor, and it never reaches the database.
 */
export function decodeArticleCursor(raw: string): { sortAt: string; id: number } | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 200) return null
  const bytes = Buffer.from(raw, 'base64')
  // Buffer.from skips characters outside the alphabet; re-encoding and
  // comparing rejects those and any trailing data.
  if (bytes.toString('base64') !== raw) return null
  const match = /^(\S+)\|(\d+)$/.exec(bytes.toString('utf8'))
  if (!match) return null
  const sortAt = match[1]
  const id = Number(match[2])
  if (!isRealTimestamp(sortAt)) return null
  if (!Number.isSafeInteger(id) || id < 1 || id > MAX_ARTICLE_ID) return null
  return { sortAt, id }
}

export type ArticleListPageOptions = {
  limit: number
  cursor?: string
  sort: ArticleSortOrder
  reviewFilter: ReviewFilter
  resolutionsOnly: boolean
}

/**
 * One page of a workspace's published articles, ordered by when they were last
 * saved with the id as tie-breaker. Pages are keyset based, so nothing is
 * skipped or repeated when articles are added between requests. Rows without a
 * sort_at count as 1970-01-01: last in 'newest', first in 'oldest'.
 */
export async function listArticlesPage(
  orgId: number,
  opts: ArticleListPageOptions
): Promise<{ articles: KBArticle[]; nextCursor: string | null }> {
  const newest = opts.sort !== 'oldest'
  const limit = Math.max(1, Math.floor(opts.limit))

  const conditions: SQL[] = [eq(kbArticles.orgId, orgId), eq(kbArticles.published, 1)]
  if (opts.reviewFilter === 'needs_review') conditions.push(eq(kbArticles.reviewState, 'needs_review'))
  else if (opts.reviewFilter === 'superseded') conditions.push(eq(kbArticles.reviewState, 'superseded'))
  if (opts.resolutionsOnly) conditions.push(isNotNull(kbArticles.sourceTicketId))

  // An absent or empty cursor is the first page; anything else must decode.
  const cursor = opts.cursor ? decodeArticleCursor(opts.cursor) : null
  if (opts.cursor && !cursor) throw new InvalidArticleCursorError()
  if (cursor) {
    conditions.push(
      newest
        ? sql`(${ARTICLE_SORT_KEY}, ${kbArticles.id}) < (${cursor.sortAt}::timestamptz, ${cursor.id}::int)`
        : sql`(${ARTICLE_SORT_KEY}, ${kbArticles.id}) > (${cursor.sortAt}::timestamptz, ${cursor.id}::int)`
    )
  }

  const rows = await listedArticlesQuery(orgId)
    .where(and(...conditions))
    .orderBy(newest ? sql`${ARTICLE_SORT_KEY} DESC` : sql`${ARTICLE_SORT_KEY} ASC`, newest ? sql`${kbArticles.id} DESC` : sql`${kbArticles.id} ASC`)
    .limit(limit + 1)

  const hasMore = rows.length > limit
  const pageRows = rows.slice(0, limit)
  const articles = pageRows.map(toListedArticle)
  if (!hasMore) return { articles, nextCursor: null }

  // The key comes from the page query itself, so the cursor matches the rows
  // returned even if one of them changes or is removed afterwards.
  const last = pageRows[pageRows.length - 1]
  return { articles, nextCursor: encodeArticleCursor(last.sortKey, last.article.id) }
}

/**
 * One published article from a workspace, shaped like a list row, or null when
 * the id is not a published article of that workspace.
 */
export async function getListedArticle(orgId: number, id: number): Promise<KBArticle | null> {
  if (!Number.isSafeInteger(id) || id < 1 || id > MAX_ARTICLE_ID) return null
  const rows = await listedArticlesQuery(orgId)
    .where(and(eq(kbArticles.orgId, orgId), eq(kbArticles.id, id), eq(kbArticles.published, 1)))
    .limit(1)
  return rows[0] ? toListedArticle(rows[0]) : null
}

export type { ArticleReviewStateCounts } from './kb-list-counts-cache'
export { forgetArticleReviewStateCounts, resetArticleReviewStateCountsCache } from './kb-list-counts-cache'

/**
 * How many published articles a workspace has in each review state, plus the
 * total as 'all'. One grouped query, kept in memory for 30 seconds per
 * workspace and per resolutions-only setting so repeated list loads do not
 * rescan a large workspace. A failed query is not kept; the next call asks again.
 */
export async function countArticleReviewStates(
  orgId: number,
  opts: { resolutionsOnly?: boolean } = {}
): Promise<ArticleReviewStateCounts> {
  const resolutionsOnly = opts.resolutionsOnly === true
  const key = countsCacheKey(orgId, resolutionsOnly)
  const now = Date.now()
  const hit = countsCache.get(key)
  if (hit && hit.expiresAt > now) return { ...hit.counts }

  const conditions: SQL[] = [eq(kbArticles.orgId, orgId), eq(kbArticles.published, 1)]
  if (resolutionsOnly) conditions.push(isNotNull(kbArticles.sourceTicketId))

  const rows = await getDb()
    .select({ state: kbArticles.reviewState, n: sql<number>`count(*)::int` })
    .from(kbArticles)
    .where(and(...conditions))
    .groupBy(kbArticles.reviewState)

  const counts = { all: 0 } as ArticleReviewStateCounts
  for (const state of REVIEW_STATES) counts[state] = 0
  for (const row of rows) {
    const n = Number(row.n)
    counts.all += n
    if ((REVIEW_STATES as readonly string[]).includes(row.state)) counts[row.state as ArticleReviewState] += n
  }

  const stamp = Date.now()
  for (const [k, entry] of countsCache) if (entry.expiresAt <= stamp) countsCache.delete(k)
  if (countsCache.size >= COUNTS_MAX_ENTRIES) {
    const oldest = countsCache.keys().next().value
    if (oldest !== undefined) countsCache.delete(oldest)
  }
  countsCache.set(key, { counts, expiresAt: stamp + COUNTS_TTL_MS })
  return { ...counts }
}

const TITLE_SEARCH_MAX_LIMIT = 50

/**
 * Published articles in a workspace whose title contains the text, newest
 * first, for picking a replacement article. Articles already marked superseded
 * are left out. The text is matched literally, so % and _ only match
 * themselves. Blank text returns nothing without querying.
 */
export async function searchArticleTitles(
  orgId: number,
  q: string,
  limit = 20
): Promise<{ id: number; question: string }[]> {
  const text = q.trim()
  if (!text) return []
  const capped = Math.min(TITLE_SEARCH_MAX_LIMIT, Math.max(1, Math.floor(Number.isFinite(limit) ? limit : 20)))

  return getDb()
    .select({ id: kbArticles.id, question: kbArticles.question })
    .from(kbArticles)
    .where(
      and(
        eq(kbArticles.orgId, orgId),
        eq(kbArticles.published, 1),
        ne(kbArticles.reviewState, 'superseded'),
        ilike(kbArticles.question, `%${escapeLike(text)}%`)
      )
    )
    .orderBy(sql`${ARTICLE_SORT_KEY} DESC`, sql`${kbArticles.id} DESC`)
    .limit(capped)
}
