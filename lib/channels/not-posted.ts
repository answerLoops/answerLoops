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
