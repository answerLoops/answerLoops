import { getDeploymentMode } from '@/lib/billing/plans'
import {
  countAIAnsweredQuestions,
  countApprovedAIAnswers,
  getPromptStates,
  markMomentShown,
} from '@/lib/db/queries/self-host-prompts'
import { logger } from '@/lib/logger'
import {
  PROMPT_MILESTONES,
  isPromptEligible,
  pickMilestonePrompt,
  type PromptMoment,
  type PromptRole,
} from './moments'

/**
 * Server-side decisions for the self-hosted prompts. Every path starts with
 * the deployment mode, so a cloud deployment never reads prompt state or
 * renders a prompt. A failure here is logged and treated as "no prompt": a
 * prompt is never worth breaking the action or page it rides along with.
 */

export interface PromptViewer {
  userId: number
  orgId: number
  role: PromptRole
}

const isSelfHosted = () => getDeploymentMode() === 'self-hosted'

/**
 * After an AI draft is approved and posted: 'first_answer' (the star ask)
 * when it is the org's first approved AI answer and this person may be shown
 * it, and null otherwise. Showing it is recorded here, since the toast it
 * becomes appears once and is not shown again.
 *
 * An org that has already reached the first milestone gets the dashboard card
 * instead, so one person is never offered two prompts for the same stretch of
 * work.
 */
export async function firstAnswerPrompt(viewer: PromptViewer): Promise<PromptMoment | null> {
  if (!isSelfHosted()) return null
  if (viewer.role !== 'owner' && viewer.role !== 'admin') return null
  try {
    if ((await countApprovedAIAnswers(viewer.orgId)) !== 1) return null
    if ((await countAIAnsweredQuestions(viewer.orgId)) >= PROMPT_MILESTONES[0].threshold) return null
    const states = await getPromptStates(viewer.userId)
    if (!isPromptEligible(states.star, viewer.role, 'first_answer')) return null
    await markMomentShown(viewer.userId, 'first_answer')
    return 'first_answer'
  } catch (err) {
    logger.warn('could not check the first-answer prompt', { module: 'self-host-prompts', error: err })
    return null
  }
}

/**
 * The dashboard's milestone card: the highest milestone the org's AI-answered
 * questions have reached whose ask this person may still be shown. One card
 * at most.
 */
export async function milestonePrompt(
  viewer: PromptViewer,
): Promise<{ moment: PromptMoment; answered: number } | null> {
  if (!isSelfHosted()) return null
  if (viewer.role !== 'owner' && viewer.role !== 'admin') return null
  try {
    const answered = await countAIAnsweredQuestions(viewer.orgId)
    if (answered < PROMPT_MILESTONES[0].threshold) return null
    const moment = pickMilestonePrompt(answered, await getPromptStates(viewer.userId), viewer.role)
    return moment ? { moment, answered } : null
  } catch (err) {
    logger.warn('could not check the milestone prompt', { module: 'self-host-prompts', error: err })
    return null
  }
}
