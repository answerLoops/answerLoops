import { markAIDraftFailed } from '@/lib/db/queries/tickets'
import { createNotification } from '@/lib/db/queries/notifications'
import { logger } from '@/lib/logger'

const MOD = 'ai/draft-failure'

/**
 * Whether retrying the draft could plausibly succeed where this attempt
 * failed. Only errors that clearly cannot change on a retry say no: the AI
 * provider rejected the request itself (a 4xx other than a timeout, conflict
 * or rate limit — a bad key, an unknown model, a malformed request), or the
 * error marks itself as not retryable. Everything else, including errors of
 * an unknown kind, says yes, because the sweep's retries are bounded anyway
 * and an outage is the case they exist for.
 */
export function isRetryableDraftError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return true
  const e = err as { isRetryable?: unknown; statusCode?: unknown; status?: unknown }
  if (e.isRetryable === false) return false
  const code = typeof e.statusCode === 'number' ? e.statusCode : typeof e.status === 'number' ? e.status : undefined
  if (code !== undefined && code >= 400 && code < 500 && code !== 408 && code !== 409 && code !== 429) return false
  return true
}

/** Tells the team, once, that a ticket's AI draft could not be generated. */
export async function notifyDraftFailed(ticketId: number, orgId: number, orgTicketNumber: number): Promise<void> {
  await createNotification(
    'ai_draft_ready',
    `AI answer failed for ticket #${orgTicketNumber} — open the ticket to reply`,
    ticketId,
    orgId
  )
}

/**
 * Records that generating a ticket's draft failed. A failure a retry cannot
 * fix hands the ticket to a person straight away. A failure a retry might fix
 * leaves the ticket pending for the stuck-ticket sweep, unless the sweep's
 * retries are already used up, in which case it is handed to a person too.
 * The team is notified only when this call is the one that handed it over.
 *
 * Never throws: it runs inside the failure handling of a background job, and
 * an error here must not hide the error being recorded.
 */
export async function recordAIDraftFailure(params: {
  ticketId: number
  orgId: number
  orgTicketNumber: number
  error: unknown
}): Promise<void> {
  const { ticketId, orgId, orgTicketNumber, error } = params
  try {
    const retryable = isRetryableDraftError(error)
    const handedOver = await markAIDraftFailed(ticketId, { onlyIfRetriesExhausted: retryable })
    if (!handedOver) {
      if (retryable) logger.info('AI draft failed — left pending for the retry sweep', { module: MOD, ticketId, orgId })
      return
    }
    logger.warn('AI draft failed — handed to a person', { module: MOD, ticketId, orgId, retryable })
    await notifyDraftFailed(ticketId, orgId, orgTicketNumber)
  } catch (err) {
    logger.error('recording the AI draft failure failed', { module: MOD, ticketId, orgId, error: err })
  }
}
