// Most articles one org's knowledge base may hold. Only `articleCapForOrg`
// below reads this; every path that writes articles (file upload, review-queue
// approval, syncs) calls the accessor so they agree on "full".
export const MAX_ARTICLES_PER_ORG = 50_000

// The article cap that applies to one org. Callers read the cap through this
// accessor rather than the constant so the limit can later vary per org
// without touching them. The org id is not consulted yet.
export async function articleCapForOrg(_orgId: number): Promise<number> {
  return MAX_ARTICLES_PER_ORG
}

// Longest answer and longest reviewer context on a review-queue item.
export const MAX_REVIEW_ANSWER_CHARS = 8000
export const MAX_REVIEW_CONTEXT_CHARS = 8000
