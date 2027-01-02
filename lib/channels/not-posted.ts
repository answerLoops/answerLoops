const PLATFORM_NAMES: Record<string, string> = {
  github: 'GitHub',
  slack: 'Slack',
  discord: 'Discord',
  telegram: 'Telegram',
  email: 'email',
  discourse: 'Discourse',
  circle: 'Circle',
  google_chat: 'Google Chat',
}

/**
 * What staff are told when a reply was meant to reach the person and didn't:
 * it is kept on the ticket, but they have not seen it. Null when it was posted,
 * or when the ticket has no channel to post into (an agent-opened ticket, whose
 * replies are only ever saved).
 */
export function notPostedMessage(platform: string, postedMessageId: string | null): string | null {
  if (postedMessageId || platform === 'mcp') return null
  const where = PLATFORM_NAMES[platform] ?? 'the conversation'
  return platform === 'email'
    ? 'Saved on the ticket, but the email could not be sent, so they have not seen it yet. Try again, or email them directly.'
    : `Saved on the ticket, but it could not be posted to ${where}, so they have not seen it yet. Try again, or reply on ${where} directly.`
}

/**
 * What staff are told when the platform never confirmed a reply, so it may or
 * may not be in front of the customer.
 */
export function unconfirmedMessage(platform: string): string {
  const where = PLATFORM_NAMES[platform] ?? 'The conversation'
  return platform === 'email'
    ? "The email provider didn't confirm this reply, so it may already have been sent. Check with them before sending it again."
    : `${where} didn't confirm this reply, so it may already be posted. Check the conversation before sending it again.`
}

/**
 * What staff are told when a reply that may already be up is sent once more and
 * refused. Nothing new was posted, but the first one may still be there.
 */
export function refusedAgainMessage(platform: string): string {
  const where = PLATFORM_NAMES[platform] ?? 'The platform'
  return platform === 'email'
    ? 'This time the email could not be sent, but the first one may have gone out. Check with them before sending it again.'
    : `${where} refused the reply this time, but the first one may still be there. Check the conversation before sending it again.`
}

/** What staff are told when their own reply is waiting for a moderator. */
export function queuedMessage(platform: string): string {
  return `Saved on the ticket. ${PLATFORM_NAMES[platform] ?? 'The platform'} is holding it for a moderator and will show it once it's approved, so don't send it again.`
}
