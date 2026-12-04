import { Resend } from 'resend'
import { sanitizeSubject } from '@/lib/email/headers'
import { renderEmail, type EmailBlock, type EmailVariant } from '@/lib/email/layout'
import { MOCK_EXTERNALS } from '@/lib/mock-mode'
import { logger } from '@/lib/logger'

const MOD = 'email/system'

/** The sender for answerLoops's own mail when RESEND_FROM is not set. */
export const DEFAULT_SYSTEM_FROM = 'hello@answerloops.com'

export interface SystemEmail {
  to: string | string[]
  subject: string
  blocks: EmailBlock[]
  variant?: EmailVariant
  /** Overrides RESEND_FROM. */
  from?: string
  replyTo?: string
  headers?: Record<string, string>
  /** Names the email in logs, e.g. 'welcome'. Never the content. */
  label: string
  /** Extra fields for the log line on failure (ids only, never content). */
  logContext?: Record<string, unknown>
  /** Logs a warning when the deployment has no email service configured. */
  warnWhenSkipped?: boolean
}

/** Whether this deployment can send email at all. */
export function systemEmailConfigured(): boolean {
  return !MOCK_EXTERNALS && !!process.env.RESEND_API_KEY
}

/**
 * Sends one of answerLoops's own emails with an HTML part and a matching
 * plain-text part. Returns whether the mail provider accepted it.
 *
 * Never throws: these emails are side effects of something else (a signup, a
 * ticket, a reminder sweep), and a mail provider having a bad minute must not
 * fail that. The provider reports a refusal as `{ error }` rather than
 * throwing, so that is checked too. Only the label, ids and the provider's
 * error are logged, never the email's content.
 */
export async function sendSystemEmail(email: SystemEmail): Promise<boolean> {
  const to = (Array.isArray(email.to) ? email.to : [email.to]).filter(Boolean)
  if (!systemEmailConfigured()) {
    if (email.warnWhenSkipped && !MOCK_EXTERNALS) {
      logger.warn(`${email.label} email skipped: RESEND_API_KEY is not set`, { module: MOD, ...email.logContext })
    }
    return false
  }
  if (to.length === 0) return false

  const { html, text } = renderEmail(email.blocks, email.variant)
  const from = email.from ?? process.env.RESEND_FROM ?? DEFAULT_SYSTEM_FROM

  try {
    const result = await new Resend(process.env.RESEND_API_KEY).emails.send({
      from,
      to,
      subject: sanitizeSubject(email.subject),
      html,
      text,
      ...(email.replyTo ? { replyTo: email.replyTo } : {}),
      ...(email.headers ? { headers: email.headers } : {}),
    })
    const error = result && typeof result === 'object' && 'error' in result ? result.error : null
    if (error) {
      logger.error(`${email.label} email was not accepted`, {
        module: MOD,
        ...email.logContext,
        from,
        providerError: (error as { name?: unknown }).name,
        providerMessage: (error as { message?: unknown }).message,
      })
      return false
    }
    return true
  } catch (err) {
    logger.error(`${email.label} email failed`, {
      module: MOD,
      ...email.logContext,
      error: err instanceof Error ? err.message : String(err),
    })
    return false
  }
}
