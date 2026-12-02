'use server'

import { requireOrgAccess } from '@/lib/auth/org'
import { getDeploymentMode } from '@/lib/billing/plans'
import { dismissPrompt } from '@/lib/db/queries/self-host-prompts'
import { isPromptMoment } from '@/lib/self-host-prompts/moments'
import { logger } from '@/lib/logger'

/**
 * Records a person's answer to a self-hosted prompt, for that prompt's ask
 * only: "Not now" (snooze) hides the ask for 60 days, "Don't ask again"
 * (forever) hides it for good. Scoped to the signed-in person; only owners
 * and admins are ever shown a prompt.
 */
export async function dismissPromptAction(
  moment: string,
  kind: 'snooze' | 'forever',
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (getDeploymentMode() !== 'self-hosted') return { ok: false, error: 'Not available' }
  if (!isPromptMoment(moment) || (kind !== 'snooze' && kind !== 'forever')) {
    return { ok: false, error: 'Invalid input' }
  }
  const access = await requireOrgAccess(['owner', 'admin'])
  if (!access.ok) return { ok: false, error: access.error }
  try {
    await dismissPrompt(access.userId, moment, kind)
    return { ok: true }
  } catch (err) {
    logger.warn('could not record the prompt answer', { module: 'actions/self-host-prompt', error: err })
    return { ok: false, error: 'Could not save that' }
  }
}
