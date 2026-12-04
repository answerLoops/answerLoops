import { sanitizeHeaderValue } from '@/lib/email/headers'
import { getOrgMembers } from '@/lib/db/queries/members'
import type { Ticket } from '@/types'
import { parseAttachmentLines } from '@/lib/slack/attachment-lines'
import { appOrigin } from '@/lib/site'
import { type BadgeTone, type EmailBlock } from '@/lib/email/layout'
import { sendSystemEmail, systemEmailConfigured } from '@/lib/email/system'
import { logger } from '@/lib/logger'

// Kept here so existing imports keep working; the one definition lives in the layout.
export { escapeHtml } from '@/lib/email/layout'

async function getAdminEmails(orgId: number): Promise<string[]> {
  const members = await getOrgMembers(orgId)
  return members
    .filter((m) => m.email && ['owner', 'admin'].includes(m.role))
    .map((m) => m.email as string)
}

export const SUPPORT_EMAIL = 'support@answerloops.com'

function appBase(): string {
  return (appOrigin() ?? process.env.AUTH_URL ?? process.env.NEXTAUTH_URL ?? 'http://localhost:3000').replace(/\/+$/, '')
}

function ticketLink(orgTicketNumber: number) {
  return `${appBase()}/tickets/${orgTicketNumber}`
}

function emailSummary(content: string): string {
  const { text, attachments } = parseAttachmentLines(content)
  return text.slice(0, 120) || `Shared ${attachments.length} attachment${attachments.length === 1 ? '' : 's'}`
}

const BADGE_TONES: BadgeTone[] = ['critical', 'high', 'medium', 'low']
const badgeTone = (priority: string): BadgeTone =>
  (BADGE_TONES as string[]).includes(priority) ? (priority as BadgeTone) : 'neutral'

/** The closing line on mail a customer can reply to. */
const personReadsIt = (lead: string): EmailBlock => ({
  type: 'paragraph',
  content: [`${lead} Reply to this email or write to `, { text: SUPPORT_EMAIL, href: `mailto:${SUPPORT_EMAIL}` }, '. A person reads it.'],
})

export async function sendNewTicketEmail(ticket: Ticket, orgId: number): Promise<void> {
  if (!systemEmailConfigured()) return
  if (!['critical', 'high'].includes(ticket.priority)) return

  const to = await getAdminEmails(orgId)
  if (to.length === 0) return

  const summary = ticket.ai_summary ?? emailSummary(ticket.content)
  const author = ticket.source_author_name ?? 'Community member'
  const url = ticketLink(ticket.org_ticket_number)

  await sendSystemEmail({
    label: 'new ticket',
    logContext: { orgId, ticketId: ticket.id },
    to,
    subject: `[${ticket.priority.toUpperCase()}] New ticket #${ticket.org_ticket_number}: ${sanitizeHeaderValue(summary).slice(0, 60)}`,
    blocks: [
      { type: 'badge', text: ticket.priority, tone: badgeTone(ticket.priority) },
      { type: 'heading', text: `New community ticket #${ticket.org_ticket_number}` },
      { type: 'fields', rows: [{ label: 'From', value: author }, { label: 'Summary', value: summary }] },
      { type: 'button', label: 'View ticket', href: url },
      { type: 'url', href: url },
    ],
  })
}

export async function sendTicketResolvedEmail(
  ticket: Ticket,
  resolvedBy: string,
  orgId: number
): Promise<void> {
  if (!systemEmailConfigured()) return

  const to = await getAdminEmails(orgId)
  if (to.length === 0) return

  const summary = ticket.ai_summary ?? emailSummary(ticket.content)
  const url = ticketLink(ticket.org_ticket_number)

  await sendSystemEmail({
    label: 'ticket resolved',
    logContext: { orgId, ticketId: ticket.id },
    to,
    subject: `Ticket #${ticket.org_ticket_number} resolved by ${resolvedBy}`,
    blocks: [
      { type: 'heading', text: `Ticket #${ticket.org_ticket_number} resolved` },
      {
        type: 'fields',
        rows: [
          { label: 'Resolved by', value: resolvedBy },
          { label: 'Summary', value: summary },
          ...(ticket.resolution_notes ? [{ label: 'Notes', value: ticket.resolution_notes }] : []),
        ],
      },
      { type: 'button', label: 'View ticket', href: url },
      { type: 'url', href: url },
    ],
  })
}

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
  const fromAddress =
    process.env.RESEND_NEWSLETTER_FROM ??
    process.env.RESEND_FROM ??
    'Nathan from answerLoops <nathan@answerloops.com>'
  const base = appOrigin() ?? 'https://answerloops.com'
  const unsubscribeUrl = `${base}/unsubscribe?token=${encodeURIComponent(unsubscribeToken)}`

  await sendSystemEmail({
    label: 'newsletter confirmation',
    variant: 'personal',
    from: fromAddress,
    to: email,
    replyTo: SUPPORT_EMAIL,
    subject: 'Thanks for signing up for the answerLoops newsletter',
    blocks: [
      { type: 'paragraph', content: 'Hey,' },
      {
        type: 'paragraph',
        content:
          "Thank you for signing up for the answerLoops newsletter. We've added you to our newsletter list — you'll hear from us when there's an integration guide or something else worth reading, and not before.",
      },
      { type: 'paragraph', content: '— Nathan, Founder of answerLoops' },
      { type: 'smallprint', content: ["Didn't mean to sign up, or changed your mind? ", { text: 'Unsubscribe', href: unsubscribeUrl }, '.'] },
    ],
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
export async function sendWelcomeEmail(email: string, name: string | null): Promise<void> {
  const first = name?.trim() ? name.trim().split(/\s+/)[0] : null
  const dashboard = appOrigin() ?? 'https://app.answerloops.com'

  await sendSystemEmail({
    label: 'welcome',
    warnWhenSkipped: true,
    to: email,
    replyTo: SUPPORT_EMAIL,
    subject: 'Welcome to answerLoops',
    blocks: [
      { type: 'heading', text: first ? `Welcome, ${first}.` : 'Welcome.' },
      {
        type: 'paragraph',
        content:
          'Thanks for signing up. Your 14-day trial has started, with every feature included and no card needed. answerLoops answers the questions your community keeps asking, straight from your docs, so your team can focus its time on building the product.',
      },
      {
        type: 'paragraph',
        content: 'The quickest start is to connect one channel and point us at your docs — the knowledge base builds itself from there.',
      },
      { type: 'button', label: 'Open your dashboard', href: `${dashboard}/dashboard` },
      personReadsIt('Questions, or something not working the way you expected?'),
      { type: 'smallprint', content: "You're receiving this because you created an answerLoops workspace." },
    ],
  })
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
  if (!to) return

  await sendSystemEmail({
    label: 'signup alert',
    warnWhenSkipped: true,
    logContext: { orgId: input.orgId },
    to,
    subject: `New signup: ${input.email}`,
    blocks: [
      { type: 'heading', text: 'New signup' },
      { type: 'paragraph', content: `${input.name?.trim() || 'No name'} <${input.email}> created workspace #${input.orgId}.` },
    ],
  })
}

export type TrialEndingKind = '3d' | '1d'

/**
 * A heads-up that the free trial is about to end, with one button straight to
 * checkout. Sent twice per trial: three days out, then one day out.
 *
 * Returns whether the mail provider accepted the message. The reminder sweep
 * needs the answer: a notice it could not send must be retried on the next
 * pass, not recorded as sent.
 */
export async function sendTrialEndingEmail(
  email: string,
  name: string | null,
  opts: { kind: TrialEndingKind; endsAt: Date; checkoutUrl: string },
): Promise<boolean> {
  const first = name?.trim() ? name.trim().split(/\s+/)[0] : null
  const lastDay = opts.kind === '1d'
  const endDate = opts.endsAt.toLocaleDateString('en-US', {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    timeZone: 'UTC',
  })

  return sendSystemEmail({
    label: 'trial ending',
    logContext: { kind: opts.kind },
    to: email,
    replyTo: SUPPORT_EMAIL,
    subject: lastDay ? 'Last day of your answerLoops trial' : 'Your answerLoops trial ends in 3 days',
    blocks: [
      { type: 'heading', text: lastDay ? 'Your trial ends tomorrow.' : 'Your trial ends in 3 days.' },
      { type: 'paragraph', content: first ? `Hi ${first},` : 'Hi,' },
      {
        type: 'paragraph',
        content: lastDay
          ? `Your free trial ends on ${endDate} (UTC). After that, answerLoops stops answering until you choose a plan.`
          : `Your free trial ends on ${endDate} (UTC). To keep your community answers going without a break, choose a plan before then.`,
      },
      {
        type: 'paragraph',
        content: 'Nothing is charged unless you subscribe, and your workspace and knowledge base are kept either way.',
      },
      { type: 'button', label: 'Choose a plan', href: opts.checkoutUrl },
      personReadsIt('Not sure which plan fits, or want more time to try it?'),
      { type: 'smallprint', content: "You're receiving this because your answerLoops trial is about to end." },
    ],
  })
}

export const FEEDBACK_NOTIFY_DEFAULT = 'hello@answerloops.com'

/**
 * Tells the operator that someone posted product feedback, since nobody is
 * watching the moderation queue all day. Sent to FEEDBACK_NOTIFY_EMAIL, falling
 * back to hello@answerloops.com.
 *
 * Never throws — the caller is a user's submit action, and a mail provider
 * having a bad minute is not a reason to fail their feedback. The feedback
 * text is user-supplied: the layout escapes it, and it is never logged.
 */
export async function sendProductFeedbackNotification(input: {
  body: string
  anonymous: boolean
}): Promise<void> {
  const to = process.env.FEEDBACK_NOTIFY_EMAIL?.trim() || FEEDBACK_NOTIFY_DEFAULT
  const preview = input.body.length > 60 ? `${input.body.slice(0, 60)}…` : input.body

  await sendSystemEmail({
    label: 'feedback alert',
    warnWhenSkipped: true,
    to,
    subject: `New product feedback: ${preview}`,
    blocks: [
      { type: 'heading', text: 'New product feedback' },
      {
        type: 'paragraph',
        content: `${input.anonymous ? 'Posted anonymously.' : 'Posted by a workspace member.'} It is waiting for review before it appears on the board.`,
      },
      { type: 'quote', text: input.body },
    ],
  })
}

export async function sendSlaBreachEmails(
  breachedTickets: { id: number; org_ticket_number: number }[],
  orgId: number
): Promise<void> {
  if (!systemEmailConfigured()) return
  if (breachedTickets.length === 0) return

  const to = await getAdminEmails(orgId)
  if (to.length === 0) return

  const many = breachedTickets.length > 1
  await sendSystemEmail({
    label: 'SLA breach',
    logContext: { orgId },
    to,
    subject: `SLA breach: ${breachedTickets.length} ticket${many ? 's' : ''} overdue`,
    blocks: [
      { type: 'heading', text: 'SLA breach alert', tone: 'danger' },
      {
        type: 'paragraph',
        content: `${breachedTickets.length} ticket${many ? 's have' : ' has'} missed their SLA deadline:`,
      },
      {
        type: 'list',
        items: breachedTickets.map((t) => ({ text: `Ticket #${t.org_ticket_number}`, href: ticketLink(t.org_ticket_number) })),
      },
      { type: 'button', label: 'View all tickets', href: `${appBase()}/tickets` },
    ],
  })
}

/**
 * OAuth mailbox revocation (Gmail or Outlook) is unavoidably reactive —
 * neither Google nor Microsoft pushes a "revoked" signal, it only surfaces
 * as an error on the next send attempt. Sent same-day so replies don't
 * silently keep falling back to the platform address without anyone noticing
 * the connection died.
 */
export async function notifyAdminsOauthDisconnected(orgId: number, provider: 'gmail' | 'outlook'): Promise<void> {
  if (!systemEmailConfigured()) return

  const to = await getAdminEmails(orgId)
  if (to.length === 0) return

  const providerLabel = provider === 'gmail' ? 'Gmail' : 'Outlook'
  await sendSystemEmail({
    label: 'mailbox disconnected',
    logContext: { orgId, provider },
    to,
    subject: `${providerLabel} connection lost — replies falling back to the default address`,
    blocks: [
      { type: 'heading', text: `${providerLabel} connection lost`, tone: 'danger' },
      {
        type: 'paragraph',
        content: `Your connected ${providerLabel} mailbox stopped accepting AI replies — this usually happens after a password change, admin revocation, or long inactivity. Replies are falling back to the platform-hosted address until you reconnect.`,
      },
      { type: 'button', label: `Reconnect ${providerLabel}`, href: `${appBase()}/integrations?tab=email` },
    ],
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
  if (!systemEmailConfigured()) return
  let to: string[]
  try {
    to = await getAdminEmails(input.orgId)
  } catch (err) {
    logger.warn('widget daily limit email skipped: could not look up the admins', {
      module: 'email',
      orgId: input.orgId,
      kind: input.kind,
      error: err instanceof Error ? err.message : String(err),
    })
    return
  }
  if (to.length === 0) return

  const limit = input.limit.toLocaleString('en-US')
  const reached = input.kind === 'reached'
  const subject = reached
    ? `AI Chat reached its daily limit of ${limit} answers`
    : `AI Chat has used 80% of its daily limit`

  await sendSystemEmail({
    label: 'widget daily limit',
    logContext: { orgId: input.orgId, kind: input.kind },
    to,
    subject,
    blocks: [
      { type: 'heading', text: subject },
      {
        type: 'paragraph',
        content: reached
          ? `AI Chat for ${input.orgName} has answered ${limit} questions in the last day, its daily limit. Visitors are told the chat is busy until the day's count resets. If this traffic is expected, you can raise the limit in AI Chat.`
          : `AI Chat for ${input.orgName} has used 80% of its daily limit of ${limit} answers. When it reaches the limit, visitors are told the chat is busy until the day's count resets. If this traffic is expected, you can raise the limit in AI Chat.`,
      },
      { type: 'button', label: 'Open AI Chat settings', href: `${appBase()}/ai-chat` },
    ],
  })
}
