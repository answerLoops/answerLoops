import { renderEmail, type EmailBlock } from '@/lib/email/layout'
import { sendSystemEmail, systemEmailConfigured } from '@/lib/email/system'
import { appOrigin } from '@/lib/site'

/**
 * The email a workspace's owners and admins get when canary questions that
 * were passing start to fail after a sync or an embedding change (#712).
 *
 * Kept as a pure builder plus a thin sender, like the lead email, so its
 * blocks can become one section of the daily digest (#833) without a rewrite.
 */

export interface CanaryDriftItem {
  question: string
  /** Must-include phrases no retrieved article contains. */
  missing: string[]
  /** Ruled-out phrases still present, with the title of the article holding each (null when it was since deleted). */
  stale: { phrase: string; articleTitle: string | null }[]
}

export interface CanaryDriftEmailInput {
  workspaceName: string
  items: CanaryDriftItem[]
  /** Where the button lands: the workspace's Canary questions tab. */
  canariesUrl: string
}

// Owner-written text, but a long question or phrase is still cut so one canary
// cannot make the email long.
const QUESTION_MAX_CHARS = 300
const PHRASE_MAX_CHARS = 120

function shorten(value: string, max: number): string {
  const text = value.replace(/\s+/g, ' ').trim()
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

const quoted = (phrase: string) => `“${shorten(phrase, PHRASE_MAX_CHARS)}”`

/** Why one canary fails, in a sentence or two. */
export function canaryDriftReason(item: CanaryDriftItem): string {
  const parts: string[] = []
  if (item.missing.length > 0) {
    parts.push(`The articles the assistant would use no longer include ${item.missing.map(quoted).join(', ')}.`)
  }
  for (const hit of item.stale) {
    parts.push(
      hit.articleTitle
        ? `${quoted(hit.phrase)} is still in “${shorten(hit.articleTitle, QUESTION_MAX_CHARS)}”.`
        : `${quoted(hit.phrase)} is still in an article the assistant would use.`
    )
  }
  return parts.join(' ') || 'It no longer passes.'
}

/** The subject and blocks of the email. */
export function canaryDriftEmail(input: CanaryDriftEmailInput): { subject: string; blocks: EmailBlock[] } {
  const count = input.items.length
  const single = count === 1
  const workspace = shorten(input.workspaceName, 48)
  const subject = single
    ? `${workspace}: a canary question stopped passing`
    : `${workspace}: ${count} canary questions stopped passing`
  const blocks: EmailBlock[] = [
    { type: 'heading', text: single ? 'A canary question stopped passing' : `${count} canary questions stopped passing`, tone: 'danger' },
    {
      type: 'paragraph',
      content: single
        ? 'This question passed its last check, and after the latest change to your knowledge base it no longer does. Customers asking it may now get a different answer.'
        : 'These questions passed their last check, and after the latest change to your knowledge base they no longer do. Customers asking them may now get a different answer.',
    },
    ...input.items.map((item): EmailBlock => ({
      type: 'item',
      title: shorten(item.question, QUESTION_MAX_CHARS),
      detail: canaryDriftReason(item),
    })),
    {
      type: 'smallprint',
      content: "You won't get another email about these questions until they pass again and then stop passing.",
    },
    { type: 'button', label: 'Open canary questions', href: input.canariesUrl },
    { type: 'url', href: input.canariesUrl },
  ]
  return { subject, blocks }
}

/** The subject, HTML and plain text of the email. Pure, so it is tested directly. */
export function renderCanaryDriftEmail(input: CanaryDriftEmailInput): { subject: string; html: string; text: string } {
  const { subject, blocks } = canaryDriftEmail(input)
  return { subject, ...renderEmail(blocks) }
}

/** Where the Canary questions tab lives, on the app's own address. */
export function canariesPageUrl(): string {
  const base = appOrigin() ?? process.env.AUTH_URL ?? process.env.NEXTAUTH_URL ?? 'http://localhost:3000'
  return `${base.replace(/\/+$/, '')}/kb?tab=canaries`
}

/**
 * Sends the drift email. Returns whether the mail provider accepted it. Never
 * throws; a deployment with no mail service sends nothing.
 */
export async function sendCanaryDriftEmail(to: string[], input: CanaryDriftEmailInput): Promise<boolean> {
  if (!systemEmailConfigured() || to.length === 0 || input.items.length === 0) return false
  const { subject, blocks } = canaryDriftEmail(input)
  return sendSystemEmail({ label: 'canary drift', to, subject, blocks })
}
