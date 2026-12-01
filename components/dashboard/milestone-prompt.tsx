import { requireOrgAccess } from '@/lib/auth/org'
import { getDeploymentMode } from '@/lib/billing/plans'
import { MOMENT_ASK } from '@/lib/self-host-prompts/moments'
import { milestonePrompt } from '@/lib/self-host-prompts/server'
import { getStarCount } from '@/lib/self-host-prompts/star-count'
import { SelfHostPrompt } from '@/components/self-host-prompt/self-host-prompt'

/**
 * The dashboard's milestone card on self-hosted installs: at 25 AI-answered
 * questions a request to star the repository, at 50 a request to share
 * feedback. One card at most, for owners and admins who have not answered
 * that ask. Renders nothing on cloud.
 *
 * Rendered inside a Suspense boundary by the dashboard page, so the star
 * count request (two seconds at most, cached for an hour) never holds up the
 * rest of the page. The count is only fetched for the star card.
 */
export async function MilestonePrompt() {
  if (getDeploymentMode() !== 'self-hosted') return null
  const access = await requireOrgAccess()
  if (!access.ok) return null
  const prompt = await milestonePrompt({ userId: access.userId, orgId: access.orgId, role: access.role })
  if (!prompt) return null
  const starCount = MOMENT_ASK[prompt.moment] === 'star' ? await getStarCount() : null
  return <SelfHostPrompt moment={prompt.moment} variant="card" starCount={starCount} />
}
