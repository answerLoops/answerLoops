import type { AIDraftStatus } from '@/types'

/**
 * How long a draft may stay 'sending' before it counts as unconfirmed.
 * Comfortably longer than a whole send: every request a send makes gives up
 * after 10 to 30 seconds, and only a few run one after another.
 */
export const DRAFT_SENDING_CUTOFF_MS = 2 * 60 * 1000

/**
 * Statuses that mean a person has acted on the draft: it is being sent, its
 * send wasn't confirmed, or it was approved or dismissed. Background drafting
 * leaves them alone, so a score that arrives late can't bring Approve back.
 */
export const ACTED_ON_STATUSES = ['sending', 'unconfirmed', 'approved', 'overridden'] as const

/**
 * The draft's status as of `now`. A send that never recorded how it ended (the
 * process stopped, or the database was down) is 'unconfirmed' once it is older
 * than the cutoff, on screen and for the actions alike.
 */
export function currentDraftStatus(status: string, sendingStartedAt: Date | null, now = Date.now()): AIDraftStatus {
  const stale = !sendingStartedAt || now - sendingStartedAt.getTime() >= DRAFT_SENDING_CUTOFF_MS
  return (status === 'sending' && stale ? 'unconfirmed' : status) as AIDraftStatus
}
