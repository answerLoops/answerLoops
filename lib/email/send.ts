import { sanitizeHeaderValue, sanitizeSubject } from '@/lib/email/headers'
import { Resend } from 'resend'
import { getOrgMembers } from '@/lib/db/queries/members'
import { MOCK_EXTERNALS } from '@/lib/mock-mode'
import type { Ticket } from '@/types'
import { parseAttachmentLines } from '@/lib/slack/attachment-lines'
import { appOrigin } from '@/lib/site'
import { logger } from '@/lib/logger'

function client() {
  return new Resend(process.env.RESEND_API_KEY)
}

function from() {
  return process.env.RESEND_FROM ?? 'notifications@yourdomain.com'
}

async function getAdminEmails(orgId: number): Promise<string[]> {
  const members = await getOrgMembers(orgId)
  return members
    .filter((m) => m.email && ['owner', 'admin'].includes(m.role))
    .map((m) => m.email as string)
}

export const SUPPORT_EMAIL = 'support@answerloops.com'

const BASE_STYLE = `font-family:sans-serif;max-width:480px;margin:0 auto;padding:32px 24px`
const MUTED = `color:#6b7280;font-size:14px`
const BADGE: Record<string, string> = {
  critical: 'background:#fee2e2;color:#991b1b',
  high: 'background:#ffedd5;color:#9a3412',
  medium: 'background:#fef9c3;color:#854d0e',
  low: 'background:#f0fdf4;color:#166534',
}

function priorityBadge(priority: string) {
  const style = BADGE[priority] ?? 'background:#f3f4f6;color:#374151'
  return `<span style="${style};font-size:11px;font-weight:600;padding:2px 8px;border-radius:4px;text-transform:uppercase">${escapeHtml(priority)}</span>`
}

function ticketLink(orgTicketNumber: number) {
  const base = process.env.AUTH_URL ?? process.env.NEXTAUTH_URL ?? 'http://localhost:3000'
  return `${base}/tickets/${orgTicketNumber}`
}

function emailSummary(content: string): string {
  const { text, attachments } = parseAttachmentLines(content)
  return text.slice(0, 120) || `Shared ${attachments.length} attachment${attachments.length === 1 ? '' : 's'}`
}

export async function sendNewTicketEmail(ticket: Ticket, orgId: number): Promise<void> {
  if (MOCK_EXTERNALS || !process.env.RESEND_API_KEY) return
  if (!['critical', 'high'].includes(ticket.priority)) return

  const to = await getAdminEmails(orgId)
  if (to.length === 0) return

  const summary = ticket.ai_summary ?? emailSummary(ticket.content)
  const author = ticket.source_author_name ?? 'Community member'
  const url = ticketLink(ticket.org_ticket_number)

  await client().emails.send({
    from: from(),
    to,
    subject: sanitizeSubject(`[${ticket.priority.toUpperCase()}] New ticket #${ticket.org_ticket_number}: ${sanitizeHeaderValue(summary).slice(0, 60)}`),
    html: `
      <div style="${BASE_STYLE}">
        <p style="margin-bottom:4px">${priorityBadge(ticket.priority)}</p>
        <h2 style="font-size:18px;font-weight:600;color:#111827;margin:8px 0">
          New community ticket #${ticket.org_ticket_number}
        </h2>
        <p style="${MUTED};margin-bottom:4px"><strong>From:</strong> ${escapeHtml(author)}</p>
        <p style="${MUTED};margin-bottom:16px"><strong>Summary:</strong> ${escapeHtml(summary)}</p>
        <a href="${url}"
           style="display:inline-block;background:#4f46e5;color:#fff;font-size:14px;font-weight:500;padding:10px 20px;border-radius:8px;text-decoration:none">
          View ticket
        </a>
        <p style="color:#9ca3af;font-size:12px;margin-top:24px">${url}</p>
      </div>
    `,
  })
}

export async function sendTicketResolvedEmail(
  ticket: Ticket,
  resolvedBy: string,
  orgId: number
): Promise<void> {
  if (MOCK_EXTERNALS || !process.env.RESEND_API_KEY) return

  const to = await getAdminEmails(orgId)
  if (to.length === 0) return

  const summary = ticket.ai_summary ?? emailSummary(ticket.content)
  const url = ticketLink(ticket.org_ticket_number)

  await client().emails.send({
    from: from(),
    to,
    subject: sanitizeSubject(`Ticket #${ticket.org_ticket_number} resolved by ${resolvedBy}`),
    html: `
      <div style="${BASE_STYLE}">
        <h2 style="font-size:18px;font-weight:600;color:#111827;margin-bottom:8px">
          Ticket #${ticket.org_ticket_number} resolved
        </h2>
        <p style="${MUTED};margin-bottom:4px"><strong>Resolved by:</strong> ${escapeHtml(resolvedBy)}</p>
        <p style="${MUTED};margin-bottom:4px"><strong>Summary:</strong> ${escapeHtml(summary)}</p>
        ${ticket.resolution_notes ? `<p style="${MUTED};margin-bottom:16px"><strong>Notes:</strong> ${escapeHtml(ticket.resolution_notes)}</p>` : '<p style="margin-bottom:16px"></p>'}
        <a href="${url}"
           style="display:inline-block;background:#4f46e5;color:#fff;font-size:14px;font-weight:500;padding:10px 20px;border-radius:8px;text-decoration:none">
          View ticket
        </a>
        <p style="color:#9ca3af;font-size:12px;margin-top:24px">${url}</p>
      </div>
    `,
  })
}

/**
 * Sent once, when a workspace is first created.
 *
 * Deliberately not sent on every sign-in: provisionUser only reaches this after
 * creating the org, so a returning user who already has a membership never gets
 * it again.
 *
 * Never throws. The caller is the sign-in path, and a transactional email
 * failing is not a reason to fail somebody's signup — they would be left with
 * an account they cannot get into because a mail provider had a bad minute.
 */
/**
 * Sent once per blog newsletter signup (and again on a resubscribe). Signed
 * personally from Nathan rather than the product's transactional voice —
 * this is a blog subscription, not an account notification, so it reads like
 * a founder writing to someone who just signed up, not a system email.
 */
export async function sendNewsletterConfirmation(
  email: string,
  unsubscribeToken: string
): Promise<void> {
  if (MOCK_EXTERNALS || !process.env.RESEND_API_KEY) return

  const fromAddress =
    process.env.RESEND_NEWSLETTER_FROM ??
    process.env.RESEND_FROM ??
    'Nathan from answerLoops <nathan@answerloops.com>'
  const base = appOrigin() ?? 'https://answerloops.com'
  const unsubscribeUrl = `${base}/unsubscribe?token=${unsubscribeToken}`

  await client().emails.send({
    from: fromAddress,
    to: [email],
    replyTo: SUPPORT_EMAIL,
    subject: 'Thanks for signing up for the answerLoops newsletter',
    html: `
      <div style="${BASE_STYLE}">
        <p style="${MUTED};margin-bottom:16px">Hey,</p>
        <p style="${MUTED};margin-bottom:16px">
          Thank you for signing up for the answerLoops newsletter. We've added you to
          our newsletter list — you'll hear from us when there's an integration guide
          or something else worth reading, and not before.
        </p>
        <p style="${MUTED};margin-bottom:24px">
          — Nathan, Founder of answerLoops
        </p>
        <p style="color:#9ca3af;font-size:12px;margin-top:24px">
          Didn't mean to sign up, or changed your mind?
          <a href="${unsubscribeUrl}" style="color:#6b7280">Unsubscribe</a>.
        </p>
      </div>
    `,
  })
}

export async function sendWelcomeEmail(email: string, name: string | null): Promise<void> {
  if (MOCK_EXTERNALS) return
  if (!process.env.RESEND_API_KEY) {
    logger.warn('Welcome email skipped: RESEND_API_KEY is not set', { module: 'email' })
    return
  }

  const fromAddress = process.env.RESEND_FROM ?? 'hello@answerloops.com'
  const greeting = name?.trim() ? `Welcome, ${escapeHtml(name.trim().split(/\s+/)[0])}.` : 'Welcome.'
  const dashboard = appOrigin() ?? 'https://app.answerloops.com'

  try {
    // The Resend SDK reports API failures (unverified sender, bad `from`, rate
    // limit) as `{ error }` on the result rather than throwing, so the catch
    // below never sees them. Read it explicitly or a rejected send is silent.
    const { error } = await client().emails.send({
      from: fromAddress,
      to: [email],
      replyTo: SUPPORT_EMAIL,
      subject: 'Welcome to answerLoops',
      html: `
        <div style="${BASE_STYLE}">
          <img src="https://answerloops.com/logo.png" alt="answerLoops" style="height:48px;margin-bottom:24px" />
          <h2 style="font-size:20px;font-weight:700;color:#111827;margin-bottom:8px">
            ${greeting}
          </h2>
          <p style="${MUTED};margin-bottom:16px">
            Thanks for signing up. Your 14-day trial has started, with every
            feature included and no card needed. answerLoops answers the
            questions your community keeps asking, straight from your docs, so
            your team can focus its time on building the product.
          </p>
          <p style="${MUTED};margin-bottom:24px">
            The quickest start is to connect one channel and point us at your
            docs — the knowledge base builds itself from there.
          </p>
          <a href="${dashboard}/dashboard"
             style="display:inline-block;background:#111827;color:#fff;font-size:14px;font-weight:500;padding:10px 20px;border-radius:8px;text-decoration:none">
            Open your dashboard
          </a>
          <p style="${MUTED};margin-top:24px">
            Questions, or something not working the way you expected? Reply to
            this email or write to
            <a href="mailto:${SUPPORT_EMAIL}" style="color:#2563eb">${SUPPORT_EMAIL}</a>
            — a person reads it.
          </p>
          <p style="color:#9ca3af;font-size:12px;margin-top:32px">
            You're receiving this because you created an answerLoops workspace.
          </p>
        </div>
      `,
    })
    if (error) {
      logger.error('Welcome email rejected by Resend', {
        module: 'email',
        from: fromAddress,
        resendError: error.name,
        resendMessage: error.message,
      })
    }
  } catch (err) {
    // Swallowed on purpose — see the note above. Logged so a provider outage is
    // visible rather than silent.
    logger.error('Welcome email failed', { module: 'email', error: err })
  }
}

/**
 * Tells the operator someone just created a cloud workspace. Off until
 * SIGNUP_ALERT_EMAIL is set. Never throws, for the same reason as the welcome
 * email: a notification must not be able to fail somebody's signup.
 */
export async function sendSignupAlertEmail(input: {
  email: string
  name: string | null
  orgId: number
}): Promise<void> {
  const to = process.env.SIGNUP_ALERT_EMAIL?.trim()
  if (MOCK_EXTERNALS || !to) return
  if (!process.env.RESEND_API_KEY) {
    logger.warn('Signup alert skipped: RESEND_API_KEY is not set', { module: 'email' })
    return
  }

  try {
    const { error } = await client().emails.send({
      from: process.env.RESEND_FROM ?? 'hello@answerloops.com',
      to: [to],
      subject: sanitizeSubject(`New signup: ${input.email}`),
      text: `${input.name?.trim() || 'No name'} <${input.email}> created workspace #${input.orgId}.`,
    })
    if (error) {
      logger.error('Signup alert rejected by Resend', {
        module: 'email',
        resendError: error.name,
        resendMessage: error.message,
      })
    }
  } catch (err) {
    logger.error('Signup alert failed', { module: 'email', error: err })
  }
}

export type TrialEndingKind = '3d' | '1d'

/**
 * A heads-up that the free trial is about to end, with one button straight to
 * checkout. Sent twice per trial: three days out, then one day out.
 *
 * Returns whether the message was actually handed to the mail provider, unlike
 * the other senders here, which swallow failures. The reminder sweep needs the
 * answer: a notice it could not send must be retried on the next pass, not
 * recorded as sent.
 */
export async function sendTrialEndingEmail(
  email: string,
  name: string | null,
  opts: { kind: TrialEndingKind; endsAt: Date; checkoutUrl: string },
): Promise<boolean> {
  if (MOCK_EXTERNALS || !process.env.RESEND_API_KEY) return false

  const fromAddress = process.env.RESEND_FROM ?? 'hello@answerloops.com'
  const first = name?.trim() ? name.trim().split(/\s+/)[0] : null
  const greeting = first ? `Hi ${escapeHtml(first)},` : 'Hi,'
  const lastDay = opts.kind === '1d'
  const endDate = opts.endsAt.toLocaleDateString('en-US', {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    timeZone: 'UTC',
  })
  const subject = lastDay
    ? 'Last day of your answerLoops trial'
    : 'Your answerLoops trial ends in 3 days'
  const headline = lastDay ? 'Your trial ends tomorrow.' : 'Your trial ends in 3 days.'
  const lead = lastDay
    ? `Your free trial ends on ${endDate} (UTC). After that, answerLoops stops answering until you choose a plan.`
    : `Your free trial ends on ${endDate} (UTC). To keep your community answers going without a break, choose a plan before then.`

  try {
    await client().emails.send({
      from: fromAddress,
      to: [email],
      replyTo: SUPPORT_EMAIL,
      subject,
      html: `
        <div style="${BASE_STYLE}">
          <img src="https://answerloops.com/logo.png" alt="answerLoops" style="height:48px;margin-bottom:24px" />
          <h2 style="font-size:20px;font-weight:700;color:#111827;margin-bottom:8px">${headline}</h2>
          <p style="${MUTED};margin-bottom:16px">${greeting}</p>
          <p style="${MUTED};margin-bottom:16px">${lead}</p>
          <p style="${MUTED};margin-bottom:24px">
            Nothing is charged unless you subscribe, and your workspace and
            knowledge base are kept either way.
          </p>
          <a href="${opts.checkoutUrl}"
             style="display:inline-block;background:#111827;color:#fff;font-size:14px;font-weight:500;padding:10px 20px;border-radius:8px;text-decoration:none">
            Choose a plan
          </a>
          <p style="${MUTED};margin-top:24px">
            Not sure which plan fits, or want more time to try it? Reply to
            this email or write to
            <a href="mailto:${SUPPORT_EMAIL}" style="color:#2563eb">${SUPPORT_EMAIL}</a>
            — a person reads it.
          </p>
          <p style="color:#9ca3af;font-size:12px;margin-top:32px">
            You're receiving this because your answerLoops trial is about to end.
          </p>
        </div>
      `,
    })
    return true
  } catch (err) {
    console.error('[email] trial ending email failed', {
      error: err instanceof Error ? err.message : String(err),
    })
    return false
  }
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

export const FEEDBACK_NOTIFY_DEFAULT = 'hello@answerloops.com'

/**
 * Tells the operator that someone posted product feedback, since nobody is
 * watching the moderation queue all day. Sent to FEEDBACK_NOTIFY_EMAIL, falling
 * back to hello@answerloops.com.
 *
 * Never throws — the caller is a user's submit action, and a mail provider
 * having a bad minute is not a reason to fail their feedback. Failures are
 * logged instead. The feedback text is user-supplied, so it is escaped before
 * it goes into the HTML body.
 */
export async function sendProductFeedbackNotification(input: {
  body: string
  anonymous: boolean
}): Promise<void> {
  if (MOCK_EXTERNALS) return
  if (!process.env.RESEND_API_KEY) {
    logger.warn('Feedback alert skipped: RESEND_API_KEY is not set', { module: 'email' })
    return
  }

  const to = process.env.FEEDBACK_NOTIFY_EMAIL?.trim() || FEEDBACK_NOTIFY_DEFAULT
  const preview = input.body.length > 60 ? `${input.body.slice(0, 60)}…` : input.body

  try {
    // The Resend SDK reports API failures (unverified sender, bad `from`, rate
    // limit) as `{ error }` on the result rather than throwing, so the catch
    // below never sees them. Read it explicitly or a rejected send is silent.
    // The feedback text is deliberately not logged.
    const { error } = await client().emails.send({
      // Same fallback as the other operator-facing senders. `from()`'s default
      // is a placeholder domain that the provider would reject.
      from: process.env.RESEND_FROM ?? FEEDBACK_NOTIFY_DEFAULT,
      to: [to],
      subject: sanitizeSubject(`New product feedback: ${preview}`),
      text: `New product feedback${input.anonymous ? ' (posted anonymously)' : ''}:\n\n${input.body}\n\nIt is waiting for review before it appears on the board.`,
      html: `
        <div style="${BASE_STYLE}">
          <h2 style="font-size:18px;font-weight:600;color:#111827;margin-bottom:8px">
            New product feedback
          </h2>
          <p style="${MUTED};margin-bottom:16px">
            ${input.anonymous ? 'Posted anonymously.' : 'Posted by a workspace member.'}
            It is waiting for review before it appears on the board.
          </p>
          <blockquote style="margin:0 0 16px;padding:12px 16px;border-left:3px solid #c7d2fe;background:#f9fafb;color:#374151;font-size:14px;white-space:pre-wrap">${escapeHtml(input.body)}</blockquote>
        </div>
      `,
    })
    if (error) {
      logger.error('Feedback alert rejected by Resend', {
        module: 'email',
        resendError: error.name,
        resendMessage: error.message,
      })
    }
  } catch (err) {
    logger.error('Feedback alert failed', { module: 'email', error: err })
  }
}

export async function sendSlaBreachEmails(
  breachedTickets: { id: number; org_ticket_number: number }[],
  orgId: number
): Promise<void> {
  if (MOCK_EXTERNALS || !process.env.RESEND_API_KEY) return
  if (breachedTickets.length === 0) return

  const to = await getAdminEmails(orgId)
  if (to.length === 0) return

  const base = process.env.AUTH_URL ?? process.env.NEXTAUTH_URL ?? 'http://localhost:3000'
  const ticketLinks = breachedTickets
    .map(
      (t) =>
        `<li><a href="${base}/tickets/${t.org_ticket_number}" style="color:#4f46e5">Ticket #${t.org_ticket_number}</a></li>`
    )
    .join('')

  await client().emails.send({
    from: from(),
    to,
    subject: `SLA breach: ${breachedTickets.length} ticket${breachedTickets.length > 1 ? 's' : ''} overdue`,
    html: `
      <div style="${BASE_STYLE}">
        <h2 style="font-size:18px;font-weight:600;color:#991b1b;margin-bottom:8px">
          SLA breach alert
        </h2>
        <p style="${MUTED};margin-bottom:16px">
          ${breachedTickets.length} ticket${breachedTickets.length > 1 ? 's have' : ' has'} missed their SLA deadline:
        </p>
        <ul style="padding-left:20px;${MUTED}">${ticketLinks}</ul>
        <p style="margin-top:24px">
          <a href="${base}/tickets"
             style="display:inline-block;background:#4f46e5;color:#fff;font-size:14px;font-weight:500;padding:10px 20px;border-radius:8px;text-decoration:none">
            View all tickets
          </a>
        </p>
      </div>
    `,
  })
}

/**
 * OAuth mailbox revocation (Gmail or Outlook) is unavoidably reactive —
 * neither Google nor Microsoft pushes a "revoked" signal, it only surfaces
 * as a generic error on the next send attempt. Sent same-day so replies
 * don't silently keep falling back to the platform address without anyone
 * noticing the connection died.
 */
export async function notifyAdminsOauthDisconnected(orgId: number, provider: 'gmail' | 'outlook'): Promise<void> {
  if (MOCK_EXTERNALS || !process.env.RESEND_API_KEY) return

  const to = await getAdminEmails(orgId)
  if (to.length === 0) return

  const base = process.env.AUTH_URL ?? process.env.NEXTAUTH_URL ?? 'http://localhost:3000'
  const settingsUrl = `${base}/integrations?tab=email`
  const providerLabel = provider === 'gmail' ? 'Gmail' : 'Outlook'

  await client().emails.send({
    from: from(),
    to,
    subject: `${providerLabel} connection lost — replies falling back to the default address`,
    html: `
      <div style="${BASE_STYLE}">
        <h2 style="font-size:18px;font-weight:600;color:#991b1b;margin-bottom:8px">
          ${providerLabel} connection lost
        </h2>
        <p style="${MUTED};margin-bottom:16px">
          Your connected ${providerLabel} mailbox stopped accepting AI replies — this usually happens after a password
          change, admin revocation, or long inactivity. Replies are falling back to the platform-hosted
          address until you reconnect.
        </p>
        <a href="${settingsUrl}"
           style="display:inline-block;background:#4f46e5;color:#fff;font-size:14px;font-weight:500;padding:10px 20px;border-radius:8px;text-decoration:none">
          Reconnect ${providerLabel}
        </a>
      </div>
    `,
  })
}

/**
 * Tells a workspace's owners and admins that its website widget has used 80%
 * of its daily answer limit, or all of it. Sent at most once each per day (see
 * dailyLimitAlert in lib/widget/usage-limits.ts), so a busy day costs two
 * emails at most. Best-effort: a failure is logged and never affects the
 * visitor's answer.
 */
export async function sendWidgetDailyLimitEmail(input: {
  orgId: number
  orgName: string
  kind: 'warning' | 'reached'
  limit: number
}): Promise<void> {
  if (MOCK_EXTERNALS || !process.env.RESEND_API_KEY) return
  try {
    const to = await getAdminEmails(input.orgId)
    if (to.length === 0) return

    const base = appOrigin() ?? process.env.AUTH_URL ?? process.env.NEXTAUTH_URL ?? 'http://localhost:3000'
    const settingsUrl = `${base.replace(/\/+$/, '')}/ai-chat`
    const limit = input.limit.toLocaleString('en-US')
    const reached = input.kind === 'reached'
    const subject = reached
      ? `AI Chat reached its daily limit of ${limit} answers`
      : `AI Chat has used 80% of its daily limit`
    // Written once and filled with the plain name for the text part and the
    // escaped name for the HTML part.
    const bodyFor = (name: string) =>
      reached
        ? `AI Chat for ${name} has answered ${limit} questions in the last day, its daily limit. Visitors are told the chat is busy until the day's count resets. If this traffic is expected, you can raise the limit in AI Chat.`
        : `AI Chat for ${name} has used 80% of its daily limit of ${limit} answers. When it reaches the limit, visitors are told the chat is busy until the day's count resets. If this traffic is expected, you can raise the limit in AI Chat.`

    const { error } = await client().emails.send({
      from: from(),
      to,
      subject,
      text: `${bodyFor(input.orgName)}\n\nAI Chat settings: ${settingsUrl}`,
      html: `
      <div style="${BASE_STYLE}">
        <h2 style="font-size:18px;font-weight:600;margin-bottom:8px">${escapeHtml(subject)}</h2>
        <p style="${MUTED};margin-bottom:16px">${bodyFor(escapeHtml(input.orgName))}</p>
        <a href="${settingsUrl}"
           style="display:inline-block;background:#4f46e5;color:#fff;font-size:14px;font-weight:500;padding:10px 20px;border-radius:8px;text-decoration:none">
          Open AI Chat settings
        </a>
      </div>
    `,
    })
    if (error) {
      logger.warn('Widget daily limit email was not accepted', { module: 'email', orgId: input.orgId, kind: input.kind })
    }
  } catch (err) {
    logger.warn('Failed to send widget daily limit email', {
      module: 'email',
      orgId: input.orgId,
      kind: input.kind,
      error: err instanceof Error ? err.message : String(err),
    })
  }
}
