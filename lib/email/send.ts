import { getOrgMembers } from '@/lib/db/queries/members'
import { getOrg } from '@/lib/db/queries/orgs'
import { logger } from '@/lib/logger'
import { PLANS } from '@/lib/billing/plans'
import { appOrigin } from '@/lib/site'
import { type EmailBlock } from '@/lib/email/layout'
import { sendSystemEmail, systemEmailConfigured } from '@/lib/email/system'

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

/** The closing line on mail a customer can reply to. */
const personReadsIt = (lead: string): EmailBlock => ({
  type: 'paragraph',
  content: [`${lead} Reply to this email or write to `, { text: SUPPORT_EMAIL, href: `mailto:${SUPPORT_EMAIL}` }, '. A person reads it.'],
})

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
 * Sent once per person, when their one free trial starts: for a new account
 * that is when it is created; for an account that already existed (one from
 * before the card-free trial, signing in again) it is when that account's
 * trial starts, and `returning` changes the wording so it does not thank them
 * for signing up. The trial ledger allows one trial per person, so this cannot
 * be sent twice.
 *
 * Never throws. The caller is the sign-in path, and a transactional email
 * failing is not a reason to fail somebody's signup — they would be left with
 * an account they cannot get into because a mail provider had a bad minute.
 */
export async function sendWelcomeEmail(
  email: string,
  name: string | null,
  opts: { returning?: boolean } = {},
): Promise<void> {
  const first = name?.trim() ? name.trim().split(/\s+/)[0] : null
  const returning = opts.returning === true
  const dashboard = appOrigin() ?? 'https://app.answerloops.com'

  await sendSystemEmail({
    label: 'welcome',
    warnWhenSkipped: true,
    to: email,
    replyTo: SUPPORT_EMAIL,
    subject: 'Welcome to answerLoops',
    blocks: [
      { type: 'heading', text: returning ? (first ? `Welcome back, ${first}.` : 'Welcome back.') : first ? `Welcome, ${first}.` : 'Welcome.' },
      {
        type: 'paragraph',
        content:
          (returning
            ? 'Your 14-day trial has started in your existing answerLoops workspace, with every feature included and no card needed.'
            : 'Thanks for signing up. Your 14-day trial has started, with every feature included and no card needed.') +
          ' answerLoops answers the questions your community keeps asking, straight from your docs, so your team can focus its time on building the product.',
      },
      {
        type: 'paragraph',
        content: 'The quickest start is to connect one channel and point us at your docs — the knowledge base builds itself from there.',
      },
      { type: 'button', label: 'Open your dashboard', href: `${dashboard}/dashboard` },
      personReadsIt('Questions, or something not working the way you expected?'),
      {
        type: 'smallprint',
        content: returning
          ? "You're receiving this because your answerLoops workspace started its free trial."
          : "You're receiving this because you created an answerLoops workspace.",
      },
    ],
  })
}

/**
 * Tells the operator a cloud workspace's free trial just started: either a new
 * signup, or an existing workspace starting its one trial
 * (`existingWorkspaceCreatedAt` set), which says so instead of reporting a
 * workspace as created. Off until
 * SIGNUP_ALERT_EMAIL is set. Never throws, for the same reason as the welcome
 * email: a notification must not be able to fail somebody's signup.
 */
export async function sendSignupAlertEmail(input: {
  email: string
  name: string | null
  orgId: number
  /** Set when the workspace already existed; when it was created. */
  existingWorkspaceCreatedAt?: string | null
}): Promise<void> {
  const to = process.env.SIGNUP_ALERT_EMAIL?.trim()
  if (!to) return
  const who = `${input.name?.trim() || 'No name'} <${input.email}>`
  const existing = input.existingWorkspaceCreatedAt !== undefined
  const createdOn = input.existingWorkspaceCreatedAt ? formatAlertDate(input.existingWorkspaceCreatedAt) : null

  await sendSystemEmail({
    label: 'signup alert',
    warnWhenSkipped: true,
    logContext: { orgId: input.orgId },
    to,
    subject: existing ? `Trial started: ${input.email}` : `New signup: ${input.email}`,
    blocks: existing
      ? [
          { type: 'heading', text: 'Trial started on an existing workspace' },
          {
            type: 'paragraph',
            content: `${who} started the free trial on workspace #${input.orgId}, which already existed${createdOn ? ` (created ${createdOn})` : ''}. No new account or workspace was created.`,
          },
        ]
      : [
          { type: 'heading', text: 'New signup' },
          { type: 'paragraph', content: `${who} created workspace #${input.orgId}.` },
        ],
  })
}

function formatAlertDate(value: string): string | null {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return null
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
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

const dollars = (cents: number) => `$${(cents / 100).toFixed(2)}`
const count = (n: number) => n.toLocaleString('en-US')

const BUDGET_PERCENT = { budget_75: 75, budget_90: 90, budget_100: 100 } as const

/**
 * Tells a workspace's owners and admins that this month's Pro overage reached
 * 75%, 90% or 100% of the budget they set. Sent once per threshold per budget
 * (lib/billing/usage-alerts.ts claims it first).
 */
export async function sendBudgetAlertEmail(
  orgId: number,
  opts: { kind: keyof typeof BUDGET_PERCENT; spentCents: number; budgetCents: number; stopped: boolean },
): Promise<boolean> {
  const to = await getAdminEmails(orgId)
  if (to.length === 0) return false
  const percent = BUDGET_PERCENT[opts.kind]
  const reached = opts.kind === 'budget_100'
  const spent = dollars(opts.spentCents)
  const budget = dollars(opts.budgetCents)

  const status = !reached
    ? `Overage this month is ${spent} of the ${budget} budget you set.`
    : opts.stopped
      ? `Overage this month has reached the ${budget} budget you set, so automated replies are paused until the month ends or you raise the budget.`
      : `Overage this month is ${spent}, past the ${budget} budget you set. Replies keep answering because "Stop answering when budget is reached" is off.`

  return sendSystemEmail({
    label: 'overage budget alert',
    logContext: { orgId, kind: opts.kind },
    to,
    replyTo: SUPPORT_EMAIL,
    subject: reached
      ? opts.stopped
        ? 'Your overage budget is used up: automated replies are paused'
        : 'Your answerLoops overage passed its monthly budget'
      : `Your answerLoops overage is at ${percent}% of its monthly budget`,
    blocks: [
      {
        type: 'heading',
        text: reached ? 'Overage budget reached' : `${percent}% of your overage budget used`,
        ...(reached && opts.stopped ? { tone: 'danger' as const } : {}),
      },
      { type: 'paragraph', content: status },
      {
        type: 'paragraph',
        content: `Overage is billed in blocks of 100 AI replies past the ${count(PLANS.pro.deflectionsPerMonth ?? 0)} included each month, on a separate invoice after the month closes.`,
      },
      { type: 'button', label: 'Review budget', href: `${appBase()}/billing` },
      personReadsIt('Questions about your bill?'),
      { type: 'smallprint', content: "You're receiving this because you're an owner or admin of this answerLoops workspace." },
    ],
  })
}

/**
 * Tells a workspace's owners and admins that its automated replies are
 * approaching the cap that applies to it: the trial's reply allowance, or the
 * included allowance on a Pro plan with no card to bill overage to. Our team
 * gets a copy at TRIAL_LIMIT_ALERT_EMAIL so the cap can be raised in time.
 *
 * Returns whether the customer email went out.
 */
export async function sendCapApproachingEmail(
  orgId: number,
  opts: { used: number; limit: number; variant: 'trial' | 'no_card' },
): Promise<boolean> {
  const to = await getAdminEmails(orgId)
  const trial = opts.variant === 'trial'
  const usedLine = trial
    ? `Your workspace has sent ${count(opts.used)} of the ${count(opts.limit)} automated replies in your trial. When it reaches ${count(opts.limit)}, automated replies pause.`
    : `Your workspace has sent ${count(opts.used)} of the ${count(opts.limit)} automated replies included this month. When it reaches ${count(opts.limit)}, automated replies pause until next month.`

  const blocks: EmailBlock[] = [
    { type: 'heading', text: trial ? 'Close to your trial reply limit' : 'Close to your included replies' },
    { type: 'paragraph', content: usedLine },
  ]
  if (trial) {
    blocks.push({
      type: 'paragraph',
      content: ['Reply to this email if you need more, or ', { text: 'choose a plan', href: `${appBase()}/billing` }, ' to keep going.'],
    })
  } else {
    blocks.push(
      {
        type: 'paragraph',
        content: 'Add a card to keep answering past it. Replies past the included allowance are billed in blocks of 100, and you can set a monthly budget on the Billing page.',
      },
      { type: 'button', label: 'Add a card', href: `${appBase()}/billing` },
    )
  }
  blocks.push({ type: 'smallprint', content: "You're receiving this because you're an owner or admin of this answerLoops workspace." })

  const customerSent = to.length > 0
    ? await sendSystemEmail({
        label: 'reply cap approaching',
        logContext: { orgId, variant: opts.variant },
        to,
        replyTo: SUPPORT_EMAIL,
        subject: trial
          ? 'Your answerLoops trial is close to its reply limit'
          : 'Your answerLoops workspace is close to its included replies',
        blocks,
      })
    : false

  const staff = process.env.TRIAL_LIMIT_ALERT_EMAIL?.trim()
  if (!staff) {
    logger.warn('Reply cap warning has no team copy: TRIAL_LIMIT_ALERT_EMAIL is not set', { module: 'email/send', orgId })
  } else {
    const org = await getOrg(orgId).catch(() => null)
    await sendSystemEmail({
      label: 'reply cap approaching (team copy)',
      logContext: { orgId, variant: opts.variant },
      to: staff,
      subject: `Reply cap approaching: ${org?.name ?? 'workspace'} (org ${orgId})`,
      blocks: [
        { type: 'heading', text: 'A workspace is near its reply cap' },
        {
          type: 'fields',
          rows: [
            { label: 'Workspace', value: `${org?.name ?? 'Unknown'} (org ${orgId})` },
            { label: 'Cap', value: trial ? 'Trial reply allowance' : 'Pro without a card' },
            { label: 'Used', value: `${count(opts.used)} of ${count(opts.limit)}` },
          ],
        },
        {
          type: 'paragraph',
          content: trial
            ? 'Raise orgs.trial_reply_allowance for this org if the workspace should keep answering.'
            : 'It stops at the included allowance until the owner adds a card.',
        },
      ],
    })
  }

  return customerSent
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
