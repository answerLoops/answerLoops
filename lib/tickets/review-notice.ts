interface ReviewNoticeInput {
  sourcePlatform: string | null
  autoDeflected: boolean
  /** Why a confident answer was held although the channel would have sent it, when recorded. */
  heldReason?: 'canary_failing' | 'repo_grounded' | 'language_unconfirmed' | 'send_unconfirmed' | 'send_queued' | null
  /** The draft was dismissed. For an answer held for a moderator, that records a rejection. */
  draftDismissed?: boolean
  /** The source channel's integration row, or null when there is none (never connected, or disconnected). */
  sourceIntegration: { auto_deflect_enabled: number } | null
}

/**
 * The line under "needs human review" on a ticket's confidence card, or null
 * when the low score alone explains the hold.
 *
 * "Needs human review" reads the same whether the answer was genuinely
 * low-confidence or nothing could be sent for it. This line covers the second
 * case: a channel only gets a notice while its integration has Automatic
 * Deflections off, when the workspace held the answer because a canary
 * question was failing, when the answer used repository code, or when the
 * reviewer could not confirm the draft is in the customer's language. An
 * automatic answer the channel never confirmed gets one too: it may or may not
 * have reached the customer.
 */
export function reviewNoticeFor({ sourcePlatform, autoDeflected, heldReason, draftDismissed, sourceIntegration }: ReviewNoticeInput): string | null {
  // Checked first: these two were sent automatically, so autoDeflected is true.
  // They also have to read correctly after the draft was approved or dismissed.
  if (heldReason === 'send_unconfirmed') {
    return 'This answer was sent automatically, but the channel did not confirm it, so it may not have been posted. Check the conversation before you send anything else.'
  }
  if (heldReason === 'send_queued') {
    return draftDismissed
      ? "This answer was sent automatically, but the moderator rejected it, so the customer hasn't seen it. Reply manually."
      : 'This answer was sent automatically, and the forum held it for a moderator. Check the topic to see whether it has been approved.'
  }
  if (autoDeflected) return null
  if (heldReason === 'canary_failing') {
    return 'This answer was held because a canary question was failing when it was written, and your workspace holds automatic replies while one fails. Nothing was sent to the customer. Check Knowledge Base → Answer checks, then approve and send the draft below, or reply manually.'
  }
  if (heldReason === 'repo_grounded') {
    return 'This answer used code from your connected repositories, so it waits for review instead of being sent automatically. Nothing was sent to the customer. Approve and send the draft below, or reply manually.'
  }
  if (heldReason === 'language_unconfirmed') {
    return 'The reviewer could not confirm that this draft is in the customer\'s language, so it waits for review. The draft was not sent to the customer. Check the language, then approve, edit or replace the draft below.'
  }
  if (sourceIntegration && sourceIntegration.auto_deflect_enabled !== 1) {
    return `Automatic replies is off for ${sourcePlatform} — nothing was sent to the customer. Approve and send the draft below, or reply manually.`
  }
  return null
}
