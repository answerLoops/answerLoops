import { getAssessment } from '@/lib/db/queries/assessments'
import { createNotification } from '@/lib/db/queries/notifications'
import { claimAIDraftTransition } from '@/lib/db/queries/tickets'

/**
 * Hands a ticket to the team when its automatic answer was never confirmed as
 * posted: the draft moves to 'needs_human' and one notification is written.
 * Does nothing when the answer was confirmed, or when somebody has already
 * approved, edited or dismissed the draft.
 *
 * Called from both places that can be last to finish: the automatic send, and
 * a teammate's own send that failed and put the draft back. Each writes its
 * result before calling this, so whichever finishes second sees both. The claim
 * lets only one of them through, so there is never a second notification.
 */
export async function handOverUnconfirmedAnswer(ticketId: number, orgId: number, orgTicketNumber: number | null): Promise<boolean> {
  const assessment = await getAssessment(ticketId)
  if (assessment?.held_reason !== 'send_unconfirmed') return false

  const claimed = await claimAIDraftTransition(ticketId, orgId, ['posted'], 'needs_human')
  if (!claimed) return false

  await createNotification(
    'ai_draft_ready',
    `Automatic answer (${Math.round(assessment.confidence * 100)}%) may not have been posted. Check the conversation, then reply — ticket #${orgTicketNumber}`,
    ticketId,
    orgId
  )
  return true
}

/**
 * Hands a ticket to the team when the platform refused a teammate's reply and
 * the customer has no answer yet. The draft was still 'posted', either because
 * the AI was scoring it or because its automatic reply never went out, so
 * nobody else knows it needs a person. Does nothing when the answer was sent
 * automatically, because that send reports how it ended itself, or when an
 * automatic reply has claimed the draft in the meantime.
 */
export async function handOverRefusedReply(ticketId: number, orgId: number, orgTicketNumber: number | null): Promise<boolean> {
  const assessment = await getAssessment(ticketId)
  if (assessment?.auto_deflected === 1) return false

  const claimed = await claimAIDraftTransition(ticketId, orgId, ['posted'], 'needs_human')
  if (!claimed) return false

  await createNotification(
    'ai_draft_ready',
    `A reply could not be posted, and the customer has no answer yet — ticket #${orgTicketNumber}`,
    ticketId,
    orgId
  )
  return true
}
