import { renderEmail, type EmailBlock } from '@/lib/email/layout'
import { sendSystemEmail, systemEmailConfigured } from '@/lib/email/system'
import { isAcceptableLeadEmail } from '@/lib/widget/lead-email-address'
import { appOrigin } from '@/lib/site'

/** The email a workspace's team gets when visitors leave their address in the website chat. */
export interface WidgetLeadEmailLead {
  email: string
  question: string | null
}

export interface WidgetLeadEmailInput {
  /** The leads to list, oldest first. */
  leads: WidgetLeadEmailLead[]
  /** How many more leads there are beyond the ones listed. */
  moreCount: number
  /** Where the button lands: the workspace's Leads page. */
  leadsUrl: string
}

// A question is one visitor sentence; a long one is cut so a single lead cannot
// make the email long.
const QUESTION_MAX_CHARS = 300

// An address that does not pass the lead check (one saved before the check
// existed, say) is never shown in an email; the lead stays on the Leads page.
const OMITTED_ADDRESS = '(address not shown: it did not look like a normal email address)'
const shownAddress = (value: string) => (isAcceptableLeadEmail(value) ? value : OMITTED_ADDRESS)

// Printed in every lead email: what the visitor typed has not been checked.
const VISITOR_TEXT_NOTE =
  'The address and question above were typed by the visitor and have not been verified. Treat any links or requests in them with care.'

function shorten(value: string, max: number): string {
  const text = value.replace(/\s+/g, ' ').trim()
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

/**
 * The subject and blocks of the email. The subject is fixed wording (with only
 * a count in it): nothing a visitor typed appears in it. Everything a visitor
 * typed, the address and the question, goes into the blocks as plain text,
 * which the shared layout escapes for the HTML part.
 */
export function widgetLeadEmail(input: WidgetLeadEmailInput): { subject: string; blocks: EmailBlock[] } {
  const total = input.leads.length + input.moreCount
  const single = total === 1
  const subject = single ? 'New lead from your website chat' : `${total} new leads from your website chat`
  const headline = single
    ? 'A visitor left their email in your website chat.'
    : `${total} visitors left their email in your website chat.`

  const blocks: EmailBlock[] = [
    { type: 'heading', text: headline },
    ...input.leads.map((lead): EmailBlock => {
      const question = lead.question ? shorten(lead.question, QUESTION_MAX_CHARS) : null
      return {
        type: 'item',
        title: shownAddress(lead.email),
        detail: question ? `Question the chat could not answer: ${question}` : 'Left their email before asking a question.',
      }
    }),
    ...(input.moreCount > 0 ? [{ type: 'paragraph', content: `+${input.moreCount} more on your Leads page.` } as EmailBlock] : []),
    { type: 'smallprint', content: VISITOR_TEXT_NOTE },
    { type: 'button', label: 'Open your leads', href: input.leadsUrl },
    { type: 'url', href: input.leadsUrl },
  ]
  return { subject, blocks }
}

/** The subject, HTML and plain text of the email. Pure, so it is tested directly. */
export function renderWidgetLeadEmail(input: WidgetLeadEmailInput): { subject: string; html: string; text: string } {
  const { subject, blocks } = widgetLeadEmail(input)
  return { subject, ...renderEmail(blocks) }
}

/** Where the Leads page lives, on the app's own address. */
export function leadsPageUrl(): string {
  const base = appOrigin() ?? process.env.AUTH_URL ?? process.env.NEXTAUTH_URL ?? 'http://localhost:3000'
  return `${base.replace(/\/+$/, '')}/leads`
}

/** Whether this deployment can send email at all (no mail service on a plain self-hosted install). */
export function emailServiceConfigured(): boolean {
  return systemEmailConfigured()
}

/**
 * Sends the lead email to the team. Returns whether the mail provider accepted
 * it, so the caller can leave the leads waiting for the next email when it did
 * not. Never throws. There is no Reply-To: replying would reach nobody useful,
 * and the visitor is never an addressee.
 */
export async function sendWidgetLeadEmail(to: string[], input: WidgetLeadEmailInput): Promise<boolean> {
  if (!emailServiceConfigured() || to.length === 0) return false
  const { subject, blocks } = widgetLeadEmail(input)
  return sendSystemEmail({ label: 'widget lead', to, subject, blocks })
}
