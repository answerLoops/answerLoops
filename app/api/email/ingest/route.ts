import { isReservedPlatformDomain } from '@/lib/email/platform-domains'
import { NextRequest } from 'next/server'
import { Resend } from 'resend'
import {
  getIntegrationByBotSecret,
  getIntegration,
  parseChannelIds,
} from '@/lib/db/queries/integrations'
import { getEmailDomainByDomain } from '@/lib/db/queries/email-domains'
import { processCommunityMessage } from '@/lib/ingest/pipeline'
import { recordCustomerReply, getTicketById, updateTicketAIDraftStatus } from '@/lib/db/queries/tickets'
import { createNotification } from '@/lib/db/queries/notifications'
import {
  claimInboundEmail,
  releaseInboundEmail,
  updateEmailMessageStatus,
  setEmailMessageTicket,
  findTicketByMessageIds,
  countRecentAutomatedRepliesTo,
  markStatusByProviderMessageId,
  type EmailMessageStatus,
} from '@/lib/db/queries/email-messages'
import { verifyResendWebhook } from '@/lib/email/webhook-verify'
import {
  normalizeHeaders,
  detectAutoResponse,
  extractSpamVerdict,
  htmlToText,
  canonicalMessageId,
  collectThreadIds,
} from '@/lib/email/inbound'
import { readSenderVerification, compactRawPayload, extractHeaderPairs } from '@/lib/email/sender-verification'
import { clampIngestContent } from '@/lib/ingest/limits'
import { rateLimitShared } from '@/lib/ratelimit'
import { readBodyCapped, readBodyBytesCapped } from '@/lib/http/read-body-capped'
import { logger } from '@/lib/logger'
import { notifyTicketActivity } from '@/lib/tickets/notify-activity'
import { removeHistory } from '@/lib/email/history'
import { parseSender } from '@/lib/email/parse-sender'

const MOD = 'api/email/ingest'
const MAX_BODY_BYTES = 2_000_000
// Backstop for a mail loop that slips past header detection: once
// answerLoops has automatically answered this many of a sender's emails
// within the window, a new email from them still becomes a ticket but is held for a
// person instead of being answered again.
const AUTOMATED_REPLY_WINDOW_MS = 60 * 60 * 1000
const AUTOMATED_REPLY_MAX = 5

type EmailIntegration = NonNullable<Awaited<ReturnType<typeof getIntegration>>>

/** The addresses an email was sent to: its To, Cc and Bcc recipients, lower-cased, without duplicates. */
function recipientAddresses(event: Record<string, unknown>): string[] {
  const addresses = new Set<string>()
  for (const field of ['to', 'cc', 'bcc']) {
    const value = event[field]
    const entries = Array.isArray(value) ? value : typeof value === 'string' && value ? [value] : []
    for (const entry of entries) {
      const { email } = parseSender(String(entry))
      if (email.includes('@')) addresses.add(email)
    }
  }
  return [...addresses]
}

/**
 * Which workspaces an email is for, from every address it was sent to. A
 * workspace receives it when one of the recipients is on a domain it has
 * verified, so a customer who writes to someone else and copies the support
 * address still reaches support. Each workspace gets the email once, with
 * the first of its addresses as the recipient.
 */
async function resolveRecipientWorkspaces(recipients: string[]): Promise<{ orgId: number; recipient: string }[]> {
  const routes: { orgId: number; recipient: string }[] = []
  const lookedUp = new Map<string, number | null>()
  for (const recipient of recipients) {
    const recipientDomain = recipient.split('@').pop()!.toLowerCase()
    if (!lookedUp.has(recipientDomain)) {
      // A platform domain never routes to a single workspace.
      const domain = isReservedPlatformDomain(recipientDomain) ? null : await getEmailDomainByDomain(recipientDomain)
      lookedUp.set(recipientDomain, domain && domain.status === 'verified' ? domain.org_id : null)
    }
    const orgId = lookedUp.get(recipientDomain)
    if (orgId != null && !routes.some((r) => r.orgId === orgId)) routes.push({ orgId, recipient })
  }
  return routes
}

/**
 * One answer for the provider when an email went to several workspaces: a
 * failure wins, so the provider retries. A workspace that already finished
 * the email treats the retry as a duplicate and does nothing.
 */
function combineResponses(responses: Response[]): Response {
  return (
    responses.find((r) => r.status >= 500) ??
    responses.find((r) => r.status === 429) ??
    responses.find((r) => !r.ok) ??
    Response.json({ ok: true })
  )
}

// Resend's outbound delivery-status webhooks reference their own internal id
// (not our RFC Message-ID) — that's why outbound sends persist provider_message_id.
async function handleDeliveryEvent(eventType: string, data: Record<string, unknown>): Promise<void> {
  const providerMessageId = String(data['email_id'] ?? data['id'] ?? '')
  if (!providerMessageId) return

  const status: EmailMessageStatus =
    eventType === 'email.bounced'
      ? 'bounced'
      : eventType === 'email.complained'
        ? 'rejected_spam'
        : 'delivery_failed'

  await markStatusByProviderMessageId(providerMessageId, status)
  logger.info('outbound delivery status updated', { module: MOD, eventType, providerMessageId, status })
}

export async function POST(req: NextRequest) {
  const contentLength = Number(req.headers.get('content-length') ?? '0')
  if (contentLength > MAX_BODY_BYTES) {
    return new Response('Payload Too Large', { status: 413 })
  }

  const resendSecret = process.env.RESEND_WEBHOOK_SECRET
  const svixId = req.headers.get('svix-id')
  const svixTimestamp = req.headers.get('svix-timestamp')
  const svixSignature = req.headers.get('svix-signature')
  const isResendWebhook = !!(resendSecret && svixId && svixSignature)

  if (isResendWebhook) {
    // Counted in bytes as the body streams, not trusted from Content-Length.
    const rawBody = await readBodyCapped(req, MAX_BODY_BYTES)
    if (rawBody === null) {
      return new Response('Payload Too Large', { status: 413 })
    }
    if (!verifyResendWebhook(rawBody, { id: svixId, timestamp: svixTimestamp, signature: svixSignature }, resendSecret!)) {
      logger.warn('resend webhook signature invalid', { module: MOD })
      return new Response('Unauthorized', { status: 401 })
    }

    let parsed: Record<string, unknown>
    try {
      parsed = JSON.parse(rawBody) as Record<string, unknown>
    } catch {
      return new Response('Bad Request', { status: 400 })
    }

    const eventType = String(parsed['type'] ?? '')
    const eventData = (parsed['data'] ?? {}) as Record<string, unknown>

    if (eventType && eventType.startsWith('email.') && eventType !== 'email.received') {
      await handleDeliveryEvent(eventType, eventData)
      return Response.json({ ok: true })
    }

    if (eventType !== 'email.received') return Response.json({ ok: true })

    const routes = await resolveRecipientWorkspaces(recipientAddresses(eventData))
    if (routes.length === 0) {
      logger.warn('received email has no verified answerLoops domain among its recipients', { module: MOD })
      return Response.json({ ok: true })
    }

    const emailId = String(eventData['email_id'] ?? '')
    const apiKey = process.env.RESEND_API_KEY
    if (!emailId || !apiKey) return new Response('Unable to retrieve received email', { status: 503 })

    const { data: received, error: receiveError } = await new Resend(apiKey).emails.receiving.get(emailId)
    if (receiveError || !received) {
      logger.error('failed to retrieve received email from Resend', {
        module: MOD,
        emailId,
        error: receiveError && typeof receiveError === 'object'
          ? { name: 'name' in receiveError ? receiveError.name : undefined, message: 'message' in receiveError ? receiveError.message : undefined }
          : receiveError,
      })
      return new Response('Unable to retrieve received email', { status: 502 })
    }

    const data: Record<string, unknown> = {
      from: received.from,
      to: received.to,
      subject: received.subject,
      text: received.text ?? '',
      html: received.html ?? '',
      message_id: received.message_id,
      headers: received.headers ?? {},
    }
    const headersRaw = received.headers ?? {}

    const responses: Response[] = []
    for (const route of routes) {
      const integration = await getIntegration(route.orgId, 'email')
      if (!integration || integration.enabled !== 1) continue
      responses.push(await ingestForWorkspace({ orgId: route.orgId, integration, data, headersRaw, toAddress: route.recipient }))
    }
    return combineResponses(responses)
  } else {
    // Legacy BYO-provider path: shared secret header (SendGrid, Mailgun, Postmark, etc).
    const secret = req.headers.get('x-email-webhook-secret')
    if (!secret) {
      logger.warn('email ingest received without secret', { module: MOD })
      return new Response('Unauthorized', { status: 401 })
    }
    const matched = await getIntegrationByBotSecret(secret, 'email')
    if (!matched || matched.platform !== 'email') {
      logger.warn('email ingest secret did not match any org', { module: MOD })
      return new Response('Unauthorized', { status: 401 })
    }
    const integration = matched
    const orgId = integration.org_id

    let data: Record<string, unknown>
    const ct = req.headers.get('content-type') ?? ''
    const bytes = await readBodyBytesCapped(req, MAX_BODY_BYTES)
    if (bytes === null) {
      return new Response('Payload Too Large', { status: 413 })
    }
    if (ct.includes('application/json')) {
      try {
        data = JSON.parse(bytes.toString('utf8')) as Record<string, unknown>
      } catch {
        return new Response('Bad Request', { status: 400 })
      }
    } else {
      try {
        const fd = await new Response(new Uint8Array(bytes), { headers: { 'content-type': ct } }).formData()
        data = Object.fromEntries(fd.entries())
      } catch {
        return new Response('Bad Request', { status: 400 })
      }
    }
    const rawTo = data['to'] ?? data['To'] ?? ''
    const firstTo = Array.isArray(rawTo) ? String(rawTo[0] ?? '') : String(rawTo)
    const toAddress = firstTo ? parseSender(firstTo).email : ''
    return ingestForWorkspace({ orgId, integration, data, headersRaw: extractHeaderPairs(data), toAddress })
  }
}

/**
 * Turns one received email into a ticket (or a reply on one) for one
 * workspace. The email is claimed before any work starts and only marked
 * finished at the end. If anything fails part way, the claim is released and
 * the provider is told to retry, so the email is processed again instead of
 * being lost.
 */
async function ingestForWorkspace(input: {
  orgId: number
  integration: EmailIntegration
  data: Record<string, unknown>
  headersRaw: unknown
  toAddress: string
}): Promise<Response> {
  const { orgId, integration, data, headersRaw, toAddress } = input

  // Per-org rate limit — a compromised/misbehaving upstream account shouldn't
  // be able to burn this org's LLM spend or bury the ticket queue.
  const rl = await rateLimitShared(`email-ingest:${orgId}`, 60, 60_000)
  if (!rl.ok) {
    logger.warn('email ingest rate limited', { module: MOD, orgId })
    return new Response('Too Many Requests', { status: 429 })
  }

  const rawFrom = String(data['from'] ?? data['From'] ?? '')
  const subject = String(data['subject'] ?? data['Subject'] ?? '(no subject)')
  const rawText = String(data['text'] ?? data['Text'] ?? data['plain'] ?? '')
  const rawHtml = String(data['html'] ?? data['Html'] ?? '')
  const providerMessageId = String(data['message_id'] ?? data['Message-ID'] ?? data['id'] ?? '')

  if (!rawFrom) {
    logger.warn('email ingest missing from field', { module: MOD, orgId })
    return Response.json({ ok: false, error: 'missing from' }, { status: 400 })
  }

  const { name: senderName, email: senderEmail } = parseSender(rawFrom)
  const headers = normalizeHeaders(headersRaw)

  // Real RFC Message-ID: prefer the header (what the customer's client will
  // reference in In-Reply-To on their next reply), fall back to the provider id.
  const rfcMessageId = canonicalMessageId(
    headers.get('message-id') || providerMessageId || `${Date.now()}.${senderEmail}@inbound.local`
  )
  const inReplyToHeader = headers.get('in-reply-to')
  const referencesHeader = headers.get('references')

  const loopReason = detectAutoResponse(headers, senderEmail)
  const spamVerdict = extractSpamVerdict(headers, data)

  // Idempotency gate — must happen before any expensive work. A provider
  // retry of a finished message gets null here and is dropped; a retry of one
  // that failed part way gets it back and finishes it.
  const claimed = await claimInboundEmail({
    orgId,
    rfcMessageId,
    inReplyTo: inReplyToHeader,
    references: referencesHeader,
    fromAddr: senderEmail,
    toAddr: toAddress || undefined,
    subject,
    spamVerdict,
    rawPayload: compactRawPayload(data, headersRaw),
  })
  if (!claimed) {
    logger.debug('duplicate inbound email — already recorded', { module: MOD, orgId, rfcMessageId })
    return Response.json({ ok: true })
  }

  try {
    return await processClaimedEmail({
      orgId, integration, data, headersRaw, emailId: claimed.id, rfcMessageId,
      inReplyToHeader, referencesHeader, senderName, senderEmail, subject, rawText, rawHtml,
      loopReason, spamVerdict,
    })
  } catch (error) {
    logger.error('inbound email processing failed — left for the provider to retry', { module: MOD, orgId, rfcMessageId, error })
    try {
      await releaseInboundEmail(claimed.id)
    } catch (releaseError) {
      // The claim goes stale on its own, so a later retry still picks it up.
      logger.error('could not release the inbound email claim', { module: MOD, orgId, rfcMessageId, error: releaseError })
    }
    return new Response('Processing failed', { status: 500 })
  }
}

async function processClaimedEmail(input: {
  orgId: number
  integration: EmailIntegration
  data: Record<string, unknown>
  headersRaw: unknown
  emailId: number
  rfcMessageId: string
  inReplyToHeader: string | null
  referencesHeader: string | null
  senderName: string
  senderEmail: string
  subject: string
  rawText: string
  rawHtml: string
  loopReason: string | null
  spamVerdict: string | null
}): Promise<Response> {
  const {
    orgId, integration, data, headersRaw, emailId, rfcMessageId, inReplyToHeader, referencesHeader,
    senderName, senderEmail, subject, rawText, rawHtml, loopReason, spamVerdict,
  } = input

  // Loop detection first — never reply to a loop.
  if (loopReason) {
    logger.info('inbound email rejected: loop guard', { module: MOD, orgId, senderEmail, reason: loopReason })
    await updateEmailMessageStatus(emailId, 'rejected_loop')
    return Response.json({ ok: true })
  }

  if (spamVerdict) {
    logger.info('inbound email rejected: spam', { module: MOD, orgId, senderEmail, spamVerdict })
    await updateEmailMessageStatus(emailId, 'rejected_spam')
    return Response.json({ ok: true })
  }

  const allowedSenders = parseChannelIds(integration) // optional sender filter
  if (allowedSenders.length > 0) {
    const allowed = allowedSenders.some((s) => senderEmail === s || senderEmail.endsWith(`@${s}`))
    if (!allowed) {
      logger.debug('email from non-monitored sender — skipping', { module: MOD, orgId, senderEmail })
      await updateEmailMessageStatus(emailId, 'rejected_filter')
      return Response.json({ ok: true })
    }
  }

  const bodyText = rawText.trim() ? rawText : rawHtml ? htmlToText(rawHtml) : ''
  const threadIds = collectThreadIds(inReplyToHeader, referencesHeader)
  const cleanText = removeHistory({ text: bodyText, html: rawText.trim() ? undefined : rawHtml, subject, threadIds })
  const content = subject !== '(no subject)' ? `${subject}\n\n${cleanText}` : cleanText

  if (content.trim().length < 10) {
    await updateEmailMessageStatus(emailId, 'processed')
    return Response.json({ ok: true })
  }

  // Threading: does this reply belong to a ticket we already have open?
  const existingTicketId = threadIds.length > 0 ? await findTicketByMessageIds(threadIds, orgId) : null

  // A reply joins an existing ticket only when it comes from the address that
  // opened that ticket. Anything else is handled as a new conversation below.
  const existingTicket = existingTicketId ? await getTicketById(existingTicketId, orgId) : null
  const replyMatchesTicketSender =
    !!existingTicket && (existingTicket.source_author_id ?? '').trim().toLowerCase() === senderEmail

  // Messages whose sender check does not pass are held for review and do not
  // join an existing conversation.
  const senderCheck = readSenderVerification(headersRaw, data)

  if (existingTicketId && existingTicket && replyMatchesTicketSender && senderCheck.verified) {
    // Deliberately does NOT re-run the AI agent here — auto-replying to a
    // reply is exactly the shape of a mail loop, and the loop-guard headers
    // above don't catch every case. A staff notification keeps the loop-risk
    // surface minimal; a human decides whether an automated reply is safe.
    const stored = await recordCustomerReply(existingTicketId, clampIngestContent(cleanText || content), {
      authorName: senderName,
      messageId: rfcMessageId,
    })
    if (stored !== null) {
      await setEmailMessageTicket(emailId, existingTicketId)
      await updateEmailMessageStatus(emailId, 'processed')
      if (stored) await notifyTicketActivity({
        ticket: existingTicket,
        authorName: senderName,
        content: cleanText || content,
        orgId,
      })
      logger.info('inbound email appended to existing ticket', { module: MOD, orgId, ticketId: existingTicketId })
      return Response.json({ ok: true })
    }
  }

  // A new conversation can be answered automatically, so the loop backstop
  // applies here: past the limit the ticket is still created, but held.
  const sinceIso = new Date(Date.now() - AUTOMATED_REPLY_WINDOW_MS).toISOString()
  const recentAutomatedReplies = await countRecentAutomatedRepliesTo(orgId, senderEmail, sinceIso)
  const replyLimitReached = recentAutomatedReplies >= AUTOMATED_REPLY_MAX

  logger.info('email ingest received', { module: MOD, orgId, senderEmail, subject })

  const result = await processCommunityMessage(
    {
      messageId: rfcMessageId,
      content,
      authorId: senderEmail,
      authorName: senderName,
      channelId: `${senderEmail}|${rfcMessageId}`,
      platform: 'email',
    },
    orgId
  )

  // The ticket is held for a person before any answer is drafted or sent: the
  // enrichment job runs after this response and stops on this status. A
  // duplicate result here is this same email, created by an earlier delivery
  // that failed before it finished, so the hold still applies.
  if (!senderCheck.verified) {
    await updateTicketAIDraftStatus(result.ticket_id, 'needs_human', undefined, 'unverified_sender')
    await createNotification(
      'new_question',
      `Email from ${senderEmail} could not be matched to a verified sender and is waiting for review`,
      result.ticket_id,
      orgId
    )
    logger.info('inbound email held for review: sender not verified', { module: MOD, orgId, ticketId: result.ticket_id, source: senderCheck.source })
  } else if (replyLimitReached) {
    await updateTicketAIDraftStatus(result.ticket_id, 'needs_human', undefined, 'reply_limit_reached')
    await createNotification(
      'new_question',
      `Email from ${senderEmail} is waiting for review: answerLoops already answered ${recentAutomatedReplies} emails from this sender automatically in the last hour`,
      result.ticket_id,
      orgId
    )
    logger.warn('inbound email held for review: automated reply limit reached', {
      module: MOD,
      orgId,
      senderEmail,
      ticketId: result.ticket_id,
      recentAutomatedReplies,
    })
  }

  await setEmailMessageTicket(emailId, result.ticket_id)
  await updateEmailMessageStatus(emailId, 'processed')

  return Response.json({ ok: true })
}
