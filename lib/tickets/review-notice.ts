interface ReviewNoticeInput {
  sourcePlatform: string | null
  autoDeflected: boolean
  /** Why a confident answer was held although the channel would have sent it, when recorded. */
  heldReason?: 'canary_failing' | 'repo_grounded' | null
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
 * question was failing, or when the answer used repository code.
 */
export function reviewNoticeFor({ sourcePlatform, autoDeflected, heldReason, sourceIntegration }: ReviewNoticeInput): string | null {
  if (autoDeflected) return null
  if (heldReason === 'canary_failing') {
    return 'This answer was held because a canary question was failing when it was written, and your workspace holds automatic replies while one fails. Nothing was sent to the customer. Check Knowledge Base → Canary questions, then approve and send the draft below, or reply manually.'
  }
  if (heldReason === 'repo_grounded') {
    return 'This answer used code from your connected repositories, so it waits for review instead of being sent automatically. Nothing was sent to the customer. Approve and send the draft below, or reply manually.'
  }
  if (sourceIntegration && sourceIntegration.auto_deflect_enabled !== 1) {
    return `Automatic Deflections is off for ${sourcePlatform} — nothing was sent to the customer. Approve and send the draft below, or reply manually.`
  }
  return null
}
