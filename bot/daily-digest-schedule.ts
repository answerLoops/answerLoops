import { digestSendTimeAtOrBefore, nextDigestCheckAt } from '../lib/digest/schedule'

/**
 * When the bot next calls POST /api/digest/run. Kept apart from bot/index.ts
 * so it can be tested without starting the bot.
 *
 * The bot calls once a day at 08:45 New York time (nextDigestCheckAt). While
 * a call reports `retryPending`, or fails, it calls again
 * DIGEST_RETRY_DELAY_MS later, but only while the call was made within
 * DIGEST_RETRY_WINDOW_MS of that day's 08:45. After that it waits for the
 * next 08:45, so a lasting failure costs a few calls a day, not one every
 * few minutes.
 */

/** How long after a failed or unfinished call the bot calls again. */
export const DIGEST_RETRY_DELAY_MS = 5 * 60 * 1000

/** How long after the day's 08:45 a call may still be followed by a retry. */
export const DIGEST_RETRY_WINDOW_MS = 3 * 60 * 60 * 1000

/**
 * The shortest wait before the next call, so a clock that jumps around can
 * never produce a run of back-to-back calls.
 */
export const DIGEST_MIN_DELAY_MS = 2000

/** What one call to the run route came back with. */
export type DigestRunOutcome = { ok: true; retryPending: boolean } | { ok: false }

/**
 * Milliseconds until the next call.
 *
 * @param now       when the call finished.
 * @param startedAt when the call was made. The retry window is measured from
 *                  the 08:45 at or before it, so a call made before 08:45
 *                  (at startup, say) belongs to the previous day and is not
 *                  retried. The next wake is the first 08:45 after it, so a
 *                  call that starts before 08:45 and finishes after it is
 *                  followed by another straight away, not tomorrow.
 * @param outcome   what the call came back with.
 */
export function nextDigestRunDelayMs(input: { now: Date; startedAt: Date; outcome: DigestRunOutcome }): number {
  const { now, startedAt, outcome } = input
  const wantsRetry = !outcome.ok || outcome.retryPending
  if (wantsRetry) {
    const sinceSendTime = startedAt.getTime() - digestSendTimeAtOrBefore(startedAt).getTime()
    if (sinceSendTime <= DIGEST_RETRY_WINDOW_MS) return DIGEST_RETRY_DELAY_MS
  }
  return Math.max(DIGEST_MIN_DELAY_MS, nextDigestCheckAt(startedAt).getTime() - now.getTime())
}
