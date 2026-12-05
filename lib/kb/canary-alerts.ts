import { createNotification } from '@/lib/db/queries/notifications'
import type { CanaryStaleHit } from '@/lib/db/schema'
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
 * bell notification for the run. Called once per check with every canary that
 * drifted in it, after the check's own bookkeeping has claimed each alert
 * (applyCanaryDrift moves it to 'alerted'), so the same drift is never
 * reported twice. The daily email lists the alerted canaries it has not
 * listed yet; there is no separate drift email.
 *
 * Never throws. A check runs at the end of a sync, and nothing here may fail it.
 */
export async function alertCanaryDrift(orgId: number, drifted: DriftedCanary[]): Promise<void> {
  if (drifted.length === 0) return

  try {
    await createNotification('kb_canary_failing', canaryDriftNotificationText(drifted), null, orgId)
  } catch (err) {
    logger.error('canary drift notification could not be saved', { module: MOD, orgId, error: err })
  }
}
