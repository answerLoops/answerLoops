import { UnsafeUrlError } from '@/lib/http/safe-url'
import { logger } from '@/lib/logger'
import { outcomeOfErrorStatus, outcomeOfThrownSend, type UnsentOutcome } from '@/lib/email/send-outcome'

/**
 * How sending a reply to a customer's channel ended:
 *
 * - 'sent': the platform confirmed it, with the posted message's id.
 * - 'rejected': the platform refused it, or it never left. Nothing was posted,
 *   so trying again is safe.
 * - 'unknown': no usable answer came back (a timeout, a dropped connection, a
 *   server error, a success without an id), or only the first part of a long
 *   reply went out. The customer may already have it, so sending it again can
 *   post it twice.
 * - 'queued': the platform took it but holds it for a moderator (Discourse).
 *   There is no post yet, so no id, and sending it again would queue a copy.
 */
export type SendResult =
  | { outcome: 'sent'; messageId: string }
  | { outcome: 'rejected' }
  | { outcome: 'unknown' }
  | { outcome: 'queued' }

export const REJECTED: SendResult = { outcome: 'rejected' }
export const UNKNOWN: SendResult = { outcome: 'unknown' }
export const QUEUED: SendResult = { outcome: 'queued' }

/** A successful response. Without an id there is no proof the reply is up. */
export function sentAs(messageId: string | number | null | undefined): SendResult {
  return messageId == null || messageId === '' ? UNKNOWN : { outcome: 'sent', messageId: String(messageId) }
}

export function fromUnsentOutcome(outcome: UnsentOutcome): SendResult {
  return outcome === 'unknown' ? UNKNOWN : REJECTED
}

/** The request got an error response. */
export function failedWithStatus(status: number): SendResult {
  return fromUnsentOutcome(outcomeOfErrorStatus(status))
}

/** The request threw instead of returning a response. */
export function failedWithError(error: unknown): SendResult {
  if (error instanceof UnsafeUrlError) return REJECTED
  return fromUnsentOutcome(outcomeOfThrownSend(error))
}

/** The posted message's id, or null when the reply isn't confirmed as posted. */
export function confirmedMessageId(result: SendResult): string | null {
  return result.outcome === 'sent' ? result.messageId : null
}

// No new part is started after this long. With each request giving up after 10
// seconds, even a very long reply ends well before DRAFT_SENDING_CUTOFF_MS.
const PARTS_BUDGET_MS = 60_000

/**
 * Sends the parts of a long reply in order and stops at the first that isn't
 * confirmed. Once a part is up the reply is half posted, so even a refusal of
 * a later part is 'unknown': putting the draft back would post the start twice.
 * `context` says which sender it was when a part gets no answer.
 */
export async function sendInParts(
  parts: string[],
  sendPart: (text: string, index: number) => Promise<SendResult>,
  context: { module: string; [key: string]: unknown }
): Promise<SendResult> {
  const startedAt = Date.now()
  let last: SendResult = REJECTED
  for (const [i, part] of parts.entries()) {
    if (i > 0 && Date.now() - startedAt > PARTS_BUDGET_MS) return UNKNOWN
    last = await sendPart(part, i).catch((error) => {
      logger.error('no usable answer to a reply', { ...context, part: i + 1, parts: parts.length, error })
      return failedWithError(error)
    })
    if (last.outcome !== 'sent') return i === 0 ? last : UNKNOWN
  }
  return last
}
