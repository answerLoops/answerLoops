import { isSafeMessageId, sanitizeSubject } from '@/lib/email/headers'
import { randomUUID } from 'node:crypto'
import { Resend } from 'resend'
import { getIntegration } from '@/lib/db/queries/integrations'
import { getSendingDomain } from '@/lib/db/queries/email-domains'
import { getEmailOauthConnection, markEmailOauthDisconnected } from '@/lib/db/queries/email-oauth'
import type { EmailOauthConnection } from '@/lib/db/queries/email-oauth'
import { getLatestInboundForTicket, recordOutboundEmail } from '@/lib/db/queries/email-messages'
import { collectThreadIds } from '@/lib/email/inbound'
import { getValidGmailAccessToken, sendGmail } from '@/lib/email/gmail'
import { getValidOutlookAccessToken, sendOutlook } from '@/lib/email/outlook'
import { notifyAdminsOauthDisconnected } from '@/lib/email/send'
import { isReservedPlatformDomain } from '@/lib/email/platform-domains'
import type { TokenFailure } from '@/lib/email/send-outcome'
import { failedWithError, failedWithStatus, REJECTED, sentAs, UNKNOWN, type SendResult } from '@/lib/channels/send-result'
import { logger } from '@/lib/logger'

const MOD = 'email/reply'

// Resend's client has no timeout of its own.
const RESEND_TIMEOUT_MS = 20_000
const DEFAULT_DOMAIN = 'inbox.answerloops.app'

function newMessageId(domain: string): string {
  return `<${randomUUID()}@${domain}>`
}

type Thread = Awaited<ReturnType<typeof getLatestInboundForTicket>>

function buildThreadingHeaders(fromDomain: string, thread: Thread) {
  const rfcMessageId = newMessageId(fromDomain)
  const headers: Record<string, string> = { 'Message-ID': rfcMessageId }
  let references: string | null = null
  // Only well-formed Message-IDs are echoed back into headers.
  if (thread && isSafeMessageId(thread.rfc_message_id)) {
    const priorRefs = collectThreadIds(thread.in_reply_to, thread.references).filter(isSafeMessageId)
    references = [...priorRefs, thread.rfc_message_id].join(' ')
    headers['In-Reply-To'] = thread.rfc_message_id
    headers['References'] = references
  }
  return { rfcMessageId, headers, references }
}

// channelId for email = "{toAddress}|{messageId}" — legacy fallback only, used
// when there's no ticketId (or no recorded inbound thread) to resolve from.
const SIMPLE_EMAIL_RE = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/

/**
 * The address a customer's reply should go to: the one they wrote to in the
 * first place, so it comes back into answerLoops whichever mailbox sent the
 * reply. Null when it is unknown, malformed, the sending address itself, or
 * one of the platform's own domains (which never route to a workspace).
 */
function replyToAddress(thread: Thread, fromAddress: string): string | null {
  const address = thread?.to_addr?.trim().toLowerCase()
  if (!address || !SIMPLE_EMAIL_RE.test(address)) return null
  if (address === fromAddress.trim().toLowerCase()) return null
  if (isReservedPlatformDomain(address.split('@')[1])) return null
  return address
}

/**
 * How a connected-mailbox send ended: the reply's Message-ID when it went
 * out, 'fallback' when it certainly did not (so the platform address may send
 * it), or 'stop' when it may have gone out (so sending it again could deliver
 * it twice).
 */
type MailboxSendResult = { rfcMessageId: string } | 'fallback' | 'stop'

/**
 * Keeps a record of an email the provider accepted. If that fails the email is
 * still out, so it is logged and the send still counts as sent.
 */
async function recordSentEmail(email: Parameters<typeof recordOutboundEmail>[0]): Promise<void> {
  try {
    await recordOutboundEmail(email)
  } catch (err) {
    logger.error('email sent, but not recorded', { module: MOD, orgId: email.orgId, ticketId: email.ticketId ?? undefined, error: err })
  }
}

export async function sendEmailReply(
  channelId: string,
  content: string,
  orgId: number,
  ticketId?: number,
  /** True when answerLoops sends this by itself, not a team member sending or approving it. */
  automated = false
): Promise<SendResult> {
  const [fallbackToAddress] = channelId.split('|')

  // Replies are only sent for orgs that have connected their own email channel.
  const integration = await getIntegration(orgId, 'email')
  if (!integration || integration.enabled !== 1) {
    logger.warn('no connected email integration for this org — skipping reply', { module: MOD, orgId })
    return REJECTED
  }

  const thread = ticketId ? await getLatestInboundForTicket(ticketId, orgId) : null
  const toAddress = thread?.from_addr ?? fallbackToAddress
  if (!toAddress || !SIMPLE_EMAIL_RE.test(toAddress)) return REJECTED

  const subjectBase = sanitizeSubject(thread?.subject ?? '').replace(/^\s*re:\s*/i, '').trim() || 'Your support request'
  const subject = sanitizeSubject(`Re: ${subjectBase}`)

  // Try the org's connected OAuth mailbox (Gmail or Outlook) first when
  // configured — never silently drops the reply on failure (dead refresh
  // token, provider API error), it falls through to the platform Resend
  // address below instead.
  if (integration?.email_send_method === 'oauth') {
    const connection = await getEmailOauthConnection(orgId)
    if (connection?.status === 'connected') {
      const sent =
        connection.provider === 'outlook'
          ? await sendViaOutlook(connection, toAddress, subject, content, thread, orgId, ticketId, automated)
          : await sendViaGmail(connection, toAddress, subject, content, thread, orgId, ticketId, automated)
      if (sent === 'stop') {
        // The mailbox may already have delivered it. Sending it again from the
        // platform address could reach the customer twice, so this reply is
        // reported as unknown and left for a person to check.
        logger.error('connected mailbox did not confirm the reply — not resending from another address', {
          module: MOD,
          orgId,
          ticketId,
          provider: connection.provider,
        })
        return UNKNOWN
      }
      if (sent !== 'fallback') return sentAs(sent.rfcMessageId)
    } else {
      logger.warn('email_send_method is oauth but no connected mailbox — falling back', { module: MOD, orgId })
    }
  }

  const apiKey = process.env.RESEND_API_KEY
  if (!apiKey) {
    logger.warn('RESEND_API_KEY not set — cannot send email reply', { module: MOD, orgId })
    return REJECTED
  }

  // A verified domain is where this org's customer mail arrives, so it is also
  // the right address to send from whenever a connected mailbox is not doing
  // it: a lapsed mailbox falls back to the domain, not to the platform default.
  // With several domains, the reply comes from the one the customer wrote to,
  // so the conversation stays on the address they started it with. The sender
  // is always `support@` on that domain: the customer's own choice of local
  // part is never copied into the From address. The address is the
  // subdomain the workspace owner chose, with no display name added.
  let fromAddress = process.env.RESEND_FROM ?? 'support@yourdomain.com'
  if (integration?.email_send_method === 'domain' || integration?.email_send_method === 'oauth') {
    const wroteTo = thread?.to_addr?.split('@')[1]
    const domainRow = await getSendingDomain(orgId, wroteTo)
    if (domainRow) {
      fromAddress = `support@${domainRow.domain}`
    } else if (integration.email_send_method === 'domain') {
      logger.warn('email_send_method is domain but domain is not verified — falling back', {
        module: MOD,
        orgId,
      })
    }
  }
  const fromDomain = fromAddress.split('@')[1] ?? DEFAULT_DOMAIN
  const { rfcMessageId, headers, references } = buildThreadingHeaders(fromDomain, thread)
  const replyTo = replyToAddress(thread, fromAddress)

  try {
    const resend = new Resend(apiKey)
    const { data, error } = await resend.emails.send({
      from: fromAddress,
      to: [toAddress],
      subject,
      text: content,
      headers,
      ...(replyTo ? { replyTo } : {}),
    }, { signal: AbortSignal.timeout(RESEND_TIMEOUT_MS) })

    if (error) {
      logger.error('Resend reply failed', { module: MOD, orgId, ticketId, error })
      // No status means Resend was never heard from: a timeout or a dropped connection.
      return error.statusCode ? failedWithStatus(error.statusCode) : UNKNOWN
    }

    if (ticketId) {
      await recordSentEmail({
        orgId,
        rfcMessageId,
        providerMessageId: data?.id ?? null,
        inReplyTo: thread?.rfc_message_id ?? null,
        references,
        ticketId,
        fromAddr: fromAddress,
        toAddr: toAddress,
        subject,
        automated,
      })
    }

    return sentAs(rfcMessageId)
  } catch (err) {
    logger.error('email reply threw', { module: MOD, orgId, ticketId, error: err })
    return failedWithError(err)
  }
}

/**
 * What a failed token refresh means for this send. A grant the provider says
 * is gone marks the connection disconnected and tells the admins to
 * reconnect; a temporary failure leaves the connection alone. Either way this
 * reply falls back to the platform address, because nothing was sent yet.
 */
async function handleTokenFailure(failure: TokenFailure, orgId: number, provider: 'gmail' | 'outlook'): Promise<'fallback'> {
  if (failure.error === 'reauth_required') {
    await markEmailOauthDisconnected(orgId)
    await notifyAdminsOauthDisconnected(orgId, provider)
    logger.warn('mailbox reauth required — falling back to platform address', { module: MOD, orgId, provider })
  } else {
    logger.warn('mailbox token unavailable for now — falling back to platform address for this reply', { module: MOD, orgId, provider })
  }
  return 'fallback'
}

async function sendViaGmail(
  connection: EmailOauthConnection,
  toAddress: string,
  subject: string,
  content: string,
  thread: Thread,
  orgId: number,
  ticketId: number | undefined,
  automated: boolean
): Promise<MailboxSendResult> {
  const token = await getValidGmailAccessToken(connection)
  if (typeof token !== 'string') return handleTokenFailure(token, orgId, 'gmail')

  const fromDomain = connection.mailbox_address.split('@')[1] ?? DEFAULT_DOMAIN
  const { rfcMessageId, headers, references } = buildThreadingHeaders(fromDomain, thread)
  const replyTo = replyToAddress(thread, connection.mailbox_address)
  if (replyTo) headers['Reply-To'] = replyTo

  const result = await sendGmail(token, {
    to: toAddress,
    from: connection.mailbox_address,
    subject,
    text: content,
    headers,
  })
  if ('error' in result) {
    logger.error('Gmail reply failed', { module: MOD, orgId, ticketId, error: result.error, outcome: result.outcome })
    return result.outcome === 'unknown' ? 'stop' : 'fallback'
  }

  if (ticketId) {
    await recordSentEmail({
      orgId,
      rfcMessageId,
      providerMessageId: null,
      inReplyTo: thread?.rfc_message_id ?? null,
      references,
      ticketId,
      fromAddr: connection.mailbox_address,
      toAddr: toAddress,
      subject,
      automated,
    })
  }

  return { rfcMessageId }
}

// Outlook's sendMail call (the one the Mail.Send permission allows) cannot
// set the Message-ID and does not report the one Exchange assigns. The reply
// carries In-Reply-To and References, so the customer's answer still threads
// back to this ticket through the customer's own Message-ID in References.
// The row is recorded under a placeholder id on the reserved .invalid domain,
// which can never collide with a real Message-ID.
async function sendViaOutlook(
  connection: EmailOauthConnection,
  toAddress: string,
  subject: string,
  content: string,
  thread: Thread,
  orgId: number,
  ticketId: number | undefined,
  automated: boolean
): Promise<MailboxSendResult> {
  const token = await getValidOutlookAccessToken(connection)
  if (typeof token !== 'string') return handleTokenFailure(token, orgId, 'outlook')

  const fromDomain = connection.mailbox_address.split('@')[1] ?? DEFAULT_DOMAIN
  const { headers, references } = buildThreadingHeaders(fromDomain, thread)
  const replyTo = replyToAddress(thread, connection.mailbox_address)
  const result = await sendOutlook(token, {
    to: toAddress,
    from: connection.mailbox_address,
    subject,
    text: content,
    ...(headers['In-Reply-To'] ? { inReplyTo: headers['In-Reply-To'] } : {}),
    ...(references ? { references } : {}),
    ...(replyTo ? { replyTo } : {}),
  })
  if ('error' in result) {
    logger.error('Outlook reply failed', { module: MOD, orgId, ticketId, error: result.error, outcome: result.outcome })
    return result.outcome === 'unknown' ? 'stop' : 'fallback'
  }

  const rfcMessageId = newMessageId('outlook.invalid')
  if (ticketId) {
    await recordSentEmail({
      orgId,
      rfcMessageId,
      providerMessageId: null,
      inReplyTo: thread?.rfc_message_id ?? null,
      references,
      ticketId,
      fromAddr: connection.mailbox_address,
      toAddr: toAddress,
      subject,
      automated,
    })
  }

  return { rfcMessageId }
}
