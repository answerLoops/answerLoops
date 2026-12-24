import type { ArticleReviewState } from '@/types'

export type ArticleReviewStateCounts = Record<ArticleReviewState | 'all', number>

export const COUNTS_TTL_MS = 30_000
export const COUNTS_MAX_ENTRIES = 1_000

/**
 * The article list's review-state counts, kept in memory per workspace and per
 * resolutions-only setting. It lives in its own module so the query helpers
 * that write articles can clear it without importing the list queries.
 */
export const countsCache = new Map<string, { counts: ArticleReviewStateCounts; expiresAt: number }>()

export function countsCacheKey(orgId: number, resolutionsOnly: boolean): string {
  return `${orgId}:${resolutionsOnly}`
}

/** Empties the review-state counts cache. Tests call this between cases. */
export function resetArticleReviewStateCountsCache(): void {
  countsCache.clear()
}

/**
 * Drops a workspace's cached counts, for both resolutions-only settings, so the
 * next list load counts again. Called after a write changes which published
 * articles exist or their review state or source ticket. Other workspaces keep
 * their entries.
 */
export function forgetArticleReviewStateCounts(orgId: number): void {
  countsCache.delete(countsCacheKey(orgId, true))
  countsCache.delete(countsCacheKey(orgId, false))
}
