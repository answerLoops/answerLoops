import { getDeploymentMode } from '@/lib/billing/plans'
import { getOrgFlagValue } from '@/lib/db/queries/feature-flags'

// Most articles one org's knowledge base may hold. Only `articleCapForOrg`
// below reads this; every path that writes articles (file upload, review-queue
// approval, syncs) calls the accessor so they agree on "full".
export const MAX_ARTICLES_PER_ORG = 50_000
const DEFAULT_CLOUD_ARTICLE_CAP = 10_000

export async function articleCapForOrg(orgId: number): Promise<number> {
  if (getDeploymentMode() === 'self-hosted') return MAX_ARTICLES_PER_ORG
  const flag = await getOrgFlagValue(orgId, 'kb_article_limit')
  const override = Number(flag)
  return Number.isInteger(override) && override >= 1 && override <= MAX_ARTICLES_PER_ORG && String(override) === flag
    ? override
    : DEFAULT_CLOUD_ARTICLE_CAP
}
