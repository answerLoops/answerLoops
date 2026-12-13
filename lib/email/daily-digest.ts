import { isEmptyDigest, type DigestCounts } from '@/lib/digest/lines'
import { digestLink } from '@/lib/digest/links'
import type { DigestRecipientKind } from '@/lib/digest/recipients'
import { sanitizeSubject } from '@/lib/email/headers'
import { renderEmail, type EmailBlock } from '@/lib/email/layout'

/**
 * The daily email (#833): one checklist per workspace, with a count and a
 * dashboard link per line.
 *
 * It holds only fixed descriptions, counts, the workspace name and links. No
 * item details, no turn-off link and no token: every link is a plain dashboard
 * URL that opens through /go/<orgId> behind normal sign-in.
 */

export interface DailyDigestEmailInput {
  orgId: number
  orgName: string
  counts: DigestCounts
  kind: DigestRecipientKind
}

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many)

interface ActionLine {
  key: keyof DigestCounts
  copy: (n: number) => string
  label: string
  path: string
}

// The checklist, in the order it is shown. Resolved tickets are informational
// and come after these.
const ACTION_LINES: ActionLine[] = [
  {
    key: 'pastTarget',
    copy: (n) => `${n} ${plural(n, 'ticket', 'tickets')} past target`,
    label: 'Open tickets',
    path: '/tickets?pastTarget=1',
  },
  {
    key: 'waiting',
    copy: (n) => `${n} new ${plural(n, 'ticket', 'tickets')} waiting for a reply`,
    label: 'Open tickets',
    path: '/tickets?status=open',
  },
  {
    key: 'leads',
    copy: (n) => `${n} new ${plural(n, 'lead', 'leads')} from AI Chat`,
    label: 'Open leads',
    path: '/leads',
  },
  {
    key: 'canaries',
    copy: (n) => `${n} canary ${plural(n, 'question', 'questions')} stopped passing`,
    label: 'Open canary questions',
    path: '/kb?tab=canaries',
  },
  {
    key: 'limitEvents',
    copy: (n) => `AI Chat hit or neared its daily limit ${n} ${plural(n, 'time', 'times')}`,
    label: 'Open AI Chat',
    path: '/ai-chat',
  },
  {
    key: 'mailboxDisconnected',
    copy: (n) => `${n} ${plural(n, 'mailbox', 'mailboxes')} disconnected`,
    label: 'Reconnect',
    path: '/integrations?tab=email',
  },
  {
    key: 'overBudget',
    copy: () => 'Overage reached the monthly budget',
    label: 'Review budget',
    path: '/billing',
  },
]

const resolvedCopy = (n: number) => `${n} ${plural(n, 'ticket', 'tickets')} resolved`

function footer(kind: DigestRecipientKind, orgName: string): string {
  const reason =
    kind === 'admin'
      ? `You get this because you're an owner or admin of ${orgName}.`
      : `You get this because an admin added you to the daily email for ${orgName}.`
  return `${reason} You can change it in Settings → Team.`
}

/**
 * The subject and layout blocks of the email, or null when there is nothing
 * to report. Every string is plain text, so the layout escapes the workspace
 * name in the HTML part.
 */
const SUBJECT_NAME_MAX_CHARS = 48

function shortenName(value: string): string {
  const text = value.replace(/\s+/g, ' ').trim()
  return text.length > SUBJECT_NAME_MAX_CHARS ? `${text.slice(0, SUBJECT_NAME_MAX_CHARS - 1)}…` : text
}

export function dailyDigestEmail(input: DailyDigestEmailInput): { subject: string; blocks: EmailBlock[] } | null {
  const { orgId, orgName, counts, kind } = input
  if (isEmptyDigest(counts)) return null

  const actions = ACTION_LINES.filter((line) => counts[line.key] > 0)
  const subjectParts = actions.slice(0, 2).map((line) => line.copy(counts[line.key]))
  if (subjectParts.length === 0) subjectParts.push(resolvedCopy(counts.resolved))
  // The name is shortened in the subject only, so a long one never pushes the
  // counts past the subject's length cap. The body keeps the full name.
  const subject = sanitizeSubject(`${shortenName(orgName)}: ${subjectParts.join(', ')}`)

  const blocks: EmailBlock[] = [
    { type: 'heading', text: `${orgName}: what needs you today` },
    ...actions.map(
      (line): EmailBlock => ({
        type: 'paragraph',
        content: [`☐ ${line.copy(counts[line.key])} · `, { text: line.label, href: digestLink(orgId, line.path) }],
      })
    ),
  ]
  if (counts.resolved > 0) blocks.push({ type: 'paragraph', content: `✓ ${resolvedCopy(counts.resolved)}` })
  blocks.push(
    { type: 'paragraph', content: 'Sign in to answerLoops to work through these.' },
    { type: 'smallprint', content: footer(kind, orgName) }
  )
  return { subject, blocks }
}

/** The subject, HTML and plain text of the email, or null when there is nothing to report. */
export function buildDailyDigestEmail(input: DailyDigestEmailInput): { subject: string; html: string; text: string } | null {
  const email = dailyDigestEmail(input)
  if (!email) return null
  return { subject: email.subject, ...renderEmail(email.blocks) }
}
