import { createNotification } from '@/lib/db/queries/notifications'
import { getOrgMembers } from '@/lib/db/queries/members'
import { getOrg } from '@/lib/db/queries/orgs'
import { getCanaryArticleTitles } from '@/lib/db/queries/kb-canaries'
import type { CanaryStaleHit } from '@/lib/db/schema'
import { canariesPageUrl, sendCanaryDriftEmail } from '@/lib/email/canary-drift'
import { logger } from '@/lib/logger'

const MOD = 'kb/canary-alerts'

// A question is owner-written but can be long; the bell shows one line.
const BELL_QUESTION_MAX_CHARS = 120

export interface DriftedCanary {
  canaryId: number
  question: string
  missing: string[]
  stale: CanaryStaleHit[]
}

function shorten(value: string, max: number): string {
  const text = value.replace(/\s+/g, ' ').trim()
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

/** The bell line for one alert. Pure, so it is tested directly. */
export function canaryDriftNotificationText(drifted: Pick<DriftedCanary, 'question'>[]): string {
  const first = `“${shorten(drifted[0].question, BELL_QUESTION_MAX_CHARS)}”`
  return drifted.length === 1
    ? `Canary question stopped passing: ${first}`
    : `${drifted.length} canary questions stopped passing, including ${first}`
}

/**
 * Tells the workspace that canary questions which were passing now fail: one
 * bell notification for the run, and one email to the owners and admins.
 * Called once per check with every canary that drifted in it, after the
 * check's own bookkeeping has claimed each alert (applyCanaryDrift), so the
 * same drift is never reported twice.
 *
 * Never throws. A check runs at the end of a sync, and nothing here may fail
 * it. The bell and the email are attempted independently.
 */
export async function alertCanaryDrift(orgId: number, drifted: DriftedCanary[]): Promise<void> {
  if (drifted.length === 0) return

  try {
    await createNotification('kb_canary_failing', canaryDriftNotificationText(drifted), null, orgId)
  } catch (err) {
    logger.error('canary drift notification could not be saved', { module: MOD, orgId, error: err })
  }

  try {
    const [members, org, titles] = await Promise.all([
      getOrgMembers(orgId),
      getOrg(orgId),
      getCanaryArticleTitles(
        orgId,
        drifted.flatMap((d) => d.stale.map((s) => s.articleId))
      ),
    ])
    const to = [...new Set(members.filter((m) => m.email && ['owner', 'admin'].includes(m.role)).map((m) => m.email as string))]
    if (to.length === 0) {
      logger.warn('canary drift email has no owner or admin address to go to', { module: MOD, orgId })
      return
    }
    await sendCanaryDriftEmail(to, {
      workspaceName: org?.name ?? 'Your workspace',
      canariesUrl: canariesPageUrl(),
      items: drifted.map((d) => ({
        question: d.question,
        missing: d.missing,
        stale: d.stale.map((s) => ({ phrase: s.phrase, articleTitle: titles[s.articleId] ?? null })),
      })),
    })
  } catch (err) {
    logger.error('canary drift email failed', { module: MOD, orgId, error: err })
  }
}
