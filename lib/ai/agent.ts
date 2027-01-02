// Platform-wide Mastra migration reference point — see feat/mastra-platform-integration.
import { Agent } from '@mastra/core/agent'
import { createTool } from '@mastra/core/tools'
import type { MastraModelConfig } from '@mastra/core/llm'
import { chatModel, DEFAULT_CHAT_MODEL, NoAIProviderConfiguredError } from '@/lib/ai/models'
import { z } from 'zod'
import { searchCode, readFile, listFiles } from '@/lib/github/tools'
import { getConfiguredRepos } from '@/lib/github/app'
import { updateTicketAIDraft } from '@/lib/db/queries/tickets'
import { createNotification } from '@/lib/db/queries/notifications'
import { markSendUnconfirmed, saveAssessment } from '@/lib/db/queries/assessments'
import { mapAnswerMessage } from '@/lib/db/queries/feedback'
import { mapCsatMessage } from '@/lib/db/queries/csat'
import { assessAnswer, shouldAutoDeflect, AUTO_DEFLECT_THRESHOLD, ASSESS_MODEL } from '@/lib/ai/assess'
import { isInDelivery } from '@/lib/tickets/draft-delivery'
import { postReply, postReplyToGithub, sendKeepAlive, type Platform } from '@/lib/channels/post-reply'
import { getDiscordGuildByGuildId } from '@/lib/db/queries/discord-guilds'
import { confirmedMessageId, REJECTED, UNKNOWN, type SendResult } from '@/lib/channels/send-result'
import { reserveAutoDeflect } from '@/lib/billing/usage'
import { orgHasFeature } from '@/lib/billing/entitlements-server'
import { captureUnansweredQuestion } from '@/lib/kb/review-capture'
import { getIntegration } from '@/lib/db/queries/integrations'
import { claimAIDraftTransition, finishAIDraftSend, updateTicketAIDraftStatus, getTicketById, recordAnswerLoopsReply, restoreAIDraftClaim } from '@/lib/db/queries/tickets'
import { handOverUnconfirmedAnswer } from '@/lib/tickets/unconfirmed-answer'
import { logger } from '@/lib/logger'
import { recordAIDraftFailure } from '@/lib/ai/draft-failure'
import { countArticleUsage, newAnswerId, recordAnswerSources } from '@/lib/kb/usage'
import { scheduleSourceSupport } from '@/lib/kb/support/runner'
import type { AIDraftSkipReason, PriorAnswer, TicketCategory } from '@/types'
import { referenceMessage } from '@/lib/ai/reference-block'
import { createEvidenceCollector } from '@/lib/ai/assess-evidence'
import { pickWorkaround } from '@/lib/ai/workaround'
import type { Match } from '@/lib/ai/related'
import { canaryHoldActive } from '@/lib/db/queries/kb-canaries'

const MOD = 'ai/agent'

// Model calls allowed per draft. The last one is kept for writing the answer.
const MAX_DRAFT_STEPS = 5

// GitHub has no channelId-shaped destination — postReply (lib/channels/
// post-reply.ts) no-ops for it and expects callers to branch instead. Every
// call site in this file already has `ticketId` in scope, so look the
// ticket up for its owner/repo + issue number rather than threading a new
// parameter through runAIAgent's whole call chain.
async function dispatch(
  channelId: string,
  content: string,
  orgId: number,
  platform: Platform,
  ticketId?: number,
  slackChannelId?: string,
  slackThreadTs?: string,
  replyToMessageId?: string,
  mentionRoleId?: string
): Promise<SendResult> {
  if (platform === 'github' && ticketId) {
    const ticket = await getTicketById(ticketId, orgId)
    if (!ticket) return REJECTED
    return postReplyToGithub(ticket, content, orgId)
  }
  // Everything this file posts is sent by answerLoops itself.
  return postReply(channelId, content, orgId, platform, ticketId, slackChannelId, slackThreadTs, replyToMessageId, true, mentionRoleId)
}

// After answerLoops posts a reply to a ticket's channel: remember the message
// so a reaction or reply to it finds the ticket, and keep the reply in the
// ticket's conversation so the thread reads in full. `text` is what the
// customer reads, without any mention or reaction footer. Best-effort: it runs
// beside a reply that has already gone out, so a failure is logged and never
// thrown. Nothing is recorded when the channel gave no id for the post (nothing
// was posted, or it isn't confirmed or approved yet).
async function recordPostedReply(ticketId: number, result: SendResult, text: string): Promise<void> {
  const postedMessageId = confirmedMessageId(result)
  if (!postedMessageId) return
  // Each on its own: Approve looks for the saved reply to know the customer
  // already has this answer, so it has to be kept even when the mapping fails.
  try {
    await mapAnswerMessage(postedMessageId, ticketId)
  } catch (err) {
    logger.warn('could not map the posted reply to its ticket', { module: MOD, ticketId, error: err })
  }
  try {
    await recordAnswerLoopsReply(ticketId, text, { messageId: postedMessageId })
  } catch (err) {
    logger.warn('could not keep the posted reply in the ticket conversation', { module: MOD, ticketId, error: err })
  }
}

// Formats the "needs human review" @mention for the configured escalation
// role/group, per platform mention syntax. Shared by the KB-graded
// needs-human path and the bug/feature_request acknowledgment path so the
// mention format never drifts between the two.
function formatEscalationMention(
  escalationRoleId: string | null,
  platform: Platform,
  reasonText: string
): string {
  if (!escalationRoleId) return ''
  if (platform === 'discord') {
    return `\n\n<@&${escalationRoleId}> ${reasonText}`
  }
  if (platform === 'slack') {
    // Slack: S = user group, U = user, else raw
    if (escalationRoleId.startsWith('S')) return `\n\n<!subteam^${escalationRoleId}> ${reasonText}`
    if (escalationRoleId.startsWith('U')) return `\n\n<@${escalationRoleId}> ${reasonText}`
    return `\n\n${escalationRoleId} ${reasonText}`
  }
  if (platform === 'email') {
    // Email: note escalation contact in reply body (can't @mention)
    return `\n\nThis question has been flagged for human review. ${escalationRoleId} will follow up.`
  }
  if (platform === 'google_chat') {
    // Google Chat has no role/group concept like Discord/Slack — a mention
    // targets one specific user by their Chat user resource id
    // (`users/12345`), so escalationRoleId is expected in that form here.
    return `\n\n<${escalationRoleId}> ${reasonText}`
  }
  // Telegram and Discourse: plain `@username` mention
  return `\n\n@${escalationRoleId} ${reasonText}`
}

// Posts the standard "Needs Human Review" message and marks the ticket
// accordingly. Shared by the low-confidence KB-graded path and the
// bug/feature_request path (which never runs the confidence grader at all,
// so it has no percentage to show).
//
// `postDraftPublicly` defaults to true for the bug/feature_request caller,
// whose bodyText is always a generic template acknowledgment ("we don't
// have this tracked yet") — safe to post as-is, it never exposes anything
// AI wrote. The KB-graded low-confidence caller passes false: its bodyText
// is the actual AI-drafted answer, and posting an unreviewed AI answer
// publicly the moment confidence comes back low defeats the entire
// confidence-gate premise ("only high-confidence answers post
// automatically, everything else is routed to a human with a draft" — the
// draft was going out live anyway). When false, the ticket is marked
// needs_human, the draft stays saved (updateTicketAIDraft already ran
// before this) for a staff member to approve from the dashboard, and, when
// Automatic Deflections is on (`postToChannel`, below), a brief generic
// acknowledgment (never the draft text) is sent instead — asking a question
// and getting total silence is indistinguishable from a broken bot, so
// something must go out even though the real answer can't.
//
// `postToChannel` defaults to true and is set to `autoDeflectEnabled` by
// every call site. Automatic Deflections off means the bot posts no real
// content to the live channel — the ticket is still marked needs_human and
// the draft still waits on the dashboard, and an org that turned
// auto-replies off does not want the bot talking in the channel
// unsupervised. Google Chat still gets sendKeepAlive's neutral receipt in
// this case (see its doc comment in lib/channels/post-reply.ts) — that's
// not "content," it carries no information about the ticket at all, it
// only stops Chat's client from flagging the app as broken.
//
// There is deliberately no "headerLabel" param here anymore — a prior
// version prefixed every outbound message with `**[Needs Human Review —
// 70% confidence]**`, which meant a customer could read their own AI
// confidence score in plain text. That's an internal metric with no
// business being customer-facing, on any platform, so the message this
// function sends never includes it; the equivalent label still reaches
// staff via the `createNotification` call each caller makes separately.
async function postNeedsHumanReview(
  ticketId: number,
  channelId: string,
  orgId: number,
  platform: Platform,
  bodyText: string,
  escalationRoleId: string | null,
  escalationReasonText: string,
  slackChannelId?: string,
  slackThreadTs?: string,
  postDraftPublicly: boolean = true,
  postToChannel: boolean = true,
  skipReason?: AIDraftSkipReason,
  replyToMessageId?: string
): Promise<void> {
  await updateTicketAIDraftStatus(ticketId, 'needs_human', undefined, skipReason)
  if (!postToChannel) {
    await sendKeepAlive(platform, channelId, orgId)
    return
  }
  const escalationMention = formatEscalationMention(escalationRoleId, platform, escalationReasonText)
  const acknowledgment = postDraftPublicly
    ? `${bodyText}\n\n*A team member will follow up shortly.*`
    : 'Thanks for reaching out — a team member will follow up shortly.'
  const result = await dispatch(channelId, `${acknowledgment}${escalationMention}`, orgId, platform, ticketId, slackChannelId, slackThreadTs, replyToMessageId, platform === 'discord' ? escalationRoleId ?? undefined : undefined)
  await recordPostedReply(ticketId, result, acknowledgment)
}

/**
 * Sends a saved draft to the customer without a person. The draft is claimed
 * first, as it is when a person approves it: whoever acts first wins, and the
 * other does nothing. Returns false when a person already approved, edited or
 * dismissed it, otherwise what `send` returned. The draft then waits for
 * review again, or for a moderator when the platform queued the reply, so
 * `send` also has to record the reply: nobody can act on the draft before that
 * is done.
 */
async function sendUnlessHandled<T extends { result: SendResult }>(ticketId: number, orgId: number, send: () => Promise<T>): Promise<T | false> {
  const claimed = await claimAIDraftTransition(ticketId, orgId, ['posted'], 'sending')
  if (!claimed?.sendingSince) {
    logger.info('a person already handled the draft — not sending it', { module: MOD, ticketId, orgId })
    return false
  }
  const { sendingSince, previous } = claimed
  let queued = false
  try {
    const sent = await send()
    queued = sent.result.outcome === 'queued'
    return sent
  } finally {
    // If this fails the draft turns 'unconfirmed' by itself after the cutoff.
    await (queued
      ? finishAIDraftSend(ticketId, orgId, sendingSince, 'queued')
      : restoreAIDraftClaim(ticketId, orgId, sendingSince, previous)
    ).catch((err) => {
      logger.warn('could not release the draft after sending it', { module: MOD, ticketId, orgId, error: err })
    })
  }
}

export async function runAIAgent(
  ticketId: number,
  question: string,
  channelId: string,
  priorAnswers: PriorAnswer[] = [],
  orgId: number,
  platform: Platform = 'discord',
  category: TicketCategory,
  duplicates: Match[] = [],
  // The number actually shown to users ("#3") — distinct from ticketId,
  // which is the global DB primary key and must never appear in anything a
  // customer or staff member reads. See lib/db/schema.ts's tickets table.
  orgTicketNumber: number,
  // Slack-only, see postReply above: the real channel id and (if this is a
  // thread reply) the thread's ts, kept separate from `channelId` since
  // that param means something different for Discord (thread-id-or-channel)
  // than for Slack (which needs both a real channel and thread_ts).
  slackChannelId?: string,
  slackThreadTs?: string,
  // The customer's own message when the ticket has no thread: Slack and
  // Discord answers go under it rather than as a new channel message.
  replyToMessageId?: string
): Promise<void> {
  // A ticket already held for a person gets no draft and no automated message.
  // If the ticket cannot be read, nothing is drafted or sent: the ticket stays
  // for a person to pick up rather than being answered on an unknown state.
  let held: Awaited<ReturnType<typeof getTicketById>> | null = null
  try {
    held = await getTicketById(ticketId, orgId)
  } catch (error) {
    logger.error('could not read the ticket before answering — skipping automated answer', { module: MOD, ticketId, orgId, error })
    return
  }
  if (held?.ai_draft_status === 'needs_human') {
    logger.info('ticket held for review — skipping automated answer', { module: MOD, ticketId, orgId })
    return
  }
  if (held && isInDelivery(held.ai_draft_status)) {
    logger.info('this ticket\'s draft is being sent or waiting to be settled — skipping automated answer', { module: MOD, ticketId, orgId })
    return
  }

  // Load escalation config for this platform (github/mcp have no integrations row — returns null)
  const integration = platform === 'github' || platform === 'mcp'
    ? null
    : await getIntegration(orgId, platform as Exclude<Platform, 'github' | 'mcp'>).catch(() => null)
  // human_escalation is a Pro+ feature. Gated here rather than only at save
  // time, so a role id saved before a downgrade (or set before this gate
  // existed) stops being honored the moment the org's entitlement lapses —
  // not just for newly-configured roles.
  // A connected Discord server has its own escalation role; the platform-wide
  // one applies where a server has none.
  const guildRoleId = platform === 'discord' && held?.discord_guild_id
    ? await getDiscordGuildByGuildId(held.discord_guild_id)
      .then((guild) => (guild?.org_id === orgId ? guild.escalation_role_id : null))
      .catch((error) => {
        logger.warn('could not read the server escalation role', { module: MOD, ticketId, orgId, error })
        return null
      })
    : null
  const rawEscalationRoleId = guildRoleId || integration?.escalation_role_id || null
  const escalationRoleId = rawEscalationRoleId && (await orgHasFeature(orgId, 'human_escalation'))
    ? rawEscalationRoleId
    : null

  // Automatic Deflections — per-platform/per-repo toggle, default OFF.
  // Computed once up front (not just for the KB-graded path below) because
  // it now gates every automated message this function can send: while
  // it's off, nothing gets posted to the live channel for ANY ticket —
  // bug/feature acks and duplicate/workaround replies included, not only
  // the confidence-graded answer. The ticket, its AI draft, and the staff
  // notification are unaffected; only the outbound post is suppressed,
  // leaving a human to approve and send from the dashboard. GitHub has no
  // `integrations` row (see the `integration` fetch above), so its toggle
  // lives on the repo's own auto_deflect_enabled column instead.
  const channelAutoDeflect = await (async () => {
    if (platform === 'mcp') return false // no live channel regardless
    if (platform === 'github') {
      const [owner, repo] = channelId.split('/')
      if (!owner || !repo) return false
      const { getRepoByOwnerAndName } = await import('@/lib/db/queries/github')
      const repoRecord = await getRepoByOwnerAndName(owner, repo)
      return repoRecord?.auto_deflect_enabled === 1
    }
    return integration?.auto_deflect_enabled === 1
  })()

  // A workspace can choose to hold every automatic reply for review while one
  // of its canary questions is failing (Knowledge Base → Canary questions).
  // Checked only when the channel would otherwise send. If the check itself
  // fails, the channel's own switch decides, as it did before the setting.
  let heldByCanary = false
  if (channelAutoDeflect) {
    try {
      heldByCanary = await canaryHoldActive(orgId)
    } catch (err) {
      logger.error('canary hold check failed — using the channel setting', { module: MOD, ticketId, orgId, error: err })
    }
  }
  const autoDeflectEnabled = channelAutoDeflect && !heldByCanary

  // Sends a duplicate notice or a workaround, and tells the team how it ended.
  // These are never scored, so there is no assessment to record an unconfirmed
  // send on: the draft goes straight to a person, who is asked to look at the
  // conversation first. Returns whether the channel confirmed it.
  const postUnscoredReply = async (text: string, kind: 'duplicate notice' | 'workaround', postedNotice: string): Promise<boolean> => {
    if ((await updateTicketAIDraft(ticketId, text)) === false) return false
    const message = `${text}\n\n*React 👍 / 👎 if this helped. A team member will follow up if not.*`
    const sent = await sendUnlessHandled(ticketId, orgId, async () => {
      const result = await dispatch(channelId, message, orgId, platform, ticketId, slackChannelId, slackThreadTs, replyToMessageId).catch((err) => {
        logger.warn(`${kind} failed to send`, { module: MOD, ticketId, orgId, platform, error: err })
        return UNKNOWN
      })
      await recordPostedReply(ticketId, result, text)
      return { result }
    })
    if (sent === false) return false
    if (sent.result.outcome === 'sent') {
      await createNotification('ai_draft_ready', postedNotice, ticketId, orgId)
      return true
    }
    if (sent.result.outcome === 'queued') {
      await createNotification('ai_draft_ready', `The ${kind} is waiting for a moderator to approve it — ticket #${orgTicketNumber}`, ticketId, orgId)
      return false
    }
    // Only while the draft still waits: a teammate may have acted on it since.
    if (await claimAIDraftTransition(ticketId, orgId, ['posted'], 'needs_human')) {
      await createNotification(
        'ai_draft_ready',
        `The ${kind} may not have been posted. Check the conversation, then reply — ticket #${orgTicketNumber}`,
        ticketId,
        orgId
      )
    }
    logger.warn(`${kind} not confirmed as posted — routed to human`, { module: MOD, ticketId, orgId, platform })
    return false
  }

  // Bug reports and feature requests are not KB-deflectable — the fix or feature
  // doesn't exist yet, so a generated "answer" would either hallucinate a
  // resolution or explain away a real problem. Skip the KB-grounded draft and
  // the confidence grader entirely; this category never auto-deflects.
  if (category === 'bug' || category === 'feature_request') {
    try {
      if (duplicates.length > 0) {
        const top = duplicates[0]
        // top.related_id is a different ticket's global DB id — its own
        // org_ticket_number has to be looked up separately, it's never the
        // same number as the current ticket's.
        const relatedTicket = await getTicketById(top.related_id, orgId)
        const relatedNumber = relatedTicket?.org_ticket_number ?? top.related_id
        const text = `Thanks for the report — this looks like something we're already tracking as ticket #${relatedNumber}. We'll keep that ticket updated as it progresses.`
        const linked = `Duplicate report linked to ticket #${relatedNumber} — ticket #${orgTicketNumber}`
        if (autoDeflectEnabled) {
          if (!(await postUnscoredReply(text, 'duplicate notice', linked))) return
        } else {
          // Automatic Deflections off — draft stays saved for approval, no real content posts to the channel.
          if ((await updateTicketAIDraftStatus(ticketId, 'needs_human', text)) === false) return
          await createNotification('ai_draft_ready', linked, ticketId, orgId)
          await sendKeepAlive(platform, channelId, orgId)
        }
        logger.info('bug/feature_request matched to existing ticket', {
          module: MOD, ticketId, category, relatedId: top.related_id, platform, autoDeflectEnabled,
        })
        return
      }

      // A similarity match is not a workaround: it only means the text looks
      // alike. Only a candidate the judge confirms is offered; otherwise this
      // falls through to human review below.
      const workaround = priorAnswers.length > 0 ? await pickWorkaround(question, priorAnswers, orgId) : null
      if (workaround) {
        const text = `We don't have a fix for this yet, but as a workaround: ${workaround.answer}\n\nThis isn't a resolution — a team member will follow up on the underlying issue.`
        if (autoDeflectEnabled) {
          if (!(await postUnscoredReply(text, 'workaround', `Workaround posted (no fix yet) — ticket #${orgTicketNumber}`))) return
        } else {
          // Automatic Deflections off — draft stays saved for approval, no real content posts to the channel.
          if ((await updateTicketAIDraftStatus(ticketId, 'needs_human', text)) === false) return
          await createNotification('ai_draft_ready', `Workaround found (no fix yet), waiting for review — ticket #${orgTicketNumber}`, ticketId, orgId)
          await sendKeepAlive(platform, channelId, orgId)
        }
        logger.info('bug/feature_request offered KB workaround', { module: MOD, ticketId, category, platform, autoDeflectEnabled })
        return
      }

      await createNotification(
        'ai_draft_ready',
        `${category === 'bug' ? 'Bug report' : 'Feature request'} needs human review — ticket #${orgTicketNumber}`,
        ticketId,
        orgId
      )
      const bodyText = category === 'bug'
        ? "Thanks for the report — we don't have this tracked yet. A team member will take a look and follow up here."
        : "Thanks for the suggestion — we don't have this in progress yet. A team member will review it and follow up here."
      await postNeedsHumanReview(
        ticketId,
        channelId,
        orgId,
        platform,
        bodyText,
        escalationRoleId,
        `this ${category === 'bug' ? 'report' : 'request'} needs human review`,
        slackChannelId,
        slackThreadTs,
        true, // this ack is always a static template, never AI-drafted content — safe to post as-is when Automatic Deflections is on
        // The channel's own setting, not autoDeflectEnabled: the canary hold
        // holds knowledge-base answers, not this fixed acknowledgement.
        channelAutoDeflect, // off means no channel post at all, not even the generic ack
        'bug_or_feature',
        replyToMessageId
      )
      logger.info('bug/feature_request routed to human review', { module: MOD, ticketId, category, platform, autoDeflectEnabled })
    } catch (err) {
      logger.error('agent failed', { module: MOD, ticketId, error: err })
      // Left alone, the ticket would stay "AI pending" and the sweep would
      // retry it; this bounds that (see recordAIDraftFailure). A no-op when
      // the ticket already moved off pending before the error.
      await recordAIDraftFailure({ ticketId, orgId, orgTicketNumber, error: err })
    }
    return
  }

  const repos = await getConfiguredRepos(orgId)
  const hasCodeSearch = repos.length > 0
  const repoList = repos.join(', ')

  if (!hasCodeSearch) {
    logger.info('no GitHub repos configured — running agent in KB-only mode', { module: MOD, ticketId, orgId })
  }

  // Prior resolved answers for similar questions — prefer reusing these. They
  // go in a user message ahead of the question, never in the system
  // instructions, so stored text is read as material to answer from.
  const messages = [
    ...(priorAnswers.length
      ? [referenceMessage(
          `The team has already answered similar questions before. Prefer reusing and adapting these resolved answers when they fit${hasCodeSearch ? '; only search the source code if they don’t fully cover the question' : ''}.`,
          priorAnswers.map((p) => ({ question: p.summary, answer: p.answer }))
        )]
      : []),
    { role: 'user' as const, content: question },
  ]

  const system = hasCodeSearch
    ? `You are a technical support agent for an open source software project.
You have tools to search and read the project source code on GitHub.
Configured repositories: ${repoList}

Guidelines:
- Answer the user's last message. If a prior resolved answer in the reference material already covers it, reuse and adapt that instead of searching
- Otherwise search the source code before answering
- Cite specific files and relevant code when applicable
- Be concise, accurate, and helpful
- If you cannot find relevant code, say so honestly
- Format your answer in markdown for Discord
- Respond in the same language as the question.`
    : `You are a technical support agent for a software project.

Guidelines:
- Answer the user's last message using the team's prior resolved answers in the reference material when they cover it
- Do not invent project-specific details (APIs, file names, config options) that are not in the prior answers — if the prior answers don't cover the question, say honestly that a team member will follow up
- Be concise, accurate, and helpful
- Format your answer in markdown for Discord
- Respond in the same language as the question.`

  // One id for this generation, so a repeat records the answer once.
  const answerId = newAnswerId()
  try {
    const t0 = Date.now()

    // Tools are built per-call (not module-level) because they close over
    // orgId and repoList, both of which vary per ticket — see searchCode/
    // readFile/listFiles in lib/github/tools.ts.
    // What the code tools return is evidence the draft may rest on, so it is
    // kept for the grading step alongside the knowledge-base answers.
    const evidence = createEvidenceCollector()
    // Set when the draft looked anything up in the configured repositories.
    // A reply that used repository code always waits for a person to approve
    // it, even on a channel that sends automatic replies.
    let usedRepository = false
    const tools = hasCodeSearch
      ? {
          searchCode: createTool({
            id: 'searchCode',
            description: 'Search for code, functions, or patterns in the configured repositories',
            inputSchema: z.object({
              query: z.string().describe('Search query — use function names, error messages, or keywords'),
              repo: z.string().describe(`Repository in owner/repo format. Available: ${repoList}`),
            }),
            execute: async (input) => {
              usedRepository = true
              const result = await searchCode(input.query, input.repo, orgId)
              evidence.recordSearch(input.repo, input.query, result)
              return result
            },
          }),
          readFile: createTool({
            id: 'readFile',
            description: 'Read the full contents of a specific file from a repository',
            inputSchema: z.object({
              path: z.string().describe('File path relative to repo root, e.g. src/auth/index.ts'),
              repo: z.string().describe(`Repository in owner/repo format. Available: ${repoList}`),
              ref: z.string().optional().describe('Branch name or commit SHA. Leave out to read the default branch'),
            }),
            execute: async (input) => {
              usedRepository = true
              const result = await readFile(input.path, input.repo, orgId, input.ref)
              evidence.recordFile(input.repo, input.path, result)
              return result
            },
          }),
          listFiles: createTool({
            id: 'listFiles',
            description: 'List files and directories at a path in a repository',
            inputSchema: z.object({
              path: z.string().describe('Directory path, e.g. src/components or empty string for root'),
              repo: z.string().describe(`Repository in owner/repo format. Available: ${repoList}`),
            }),
            execute: async (input) => {
              usedRepository = true
              return listFiles(input.path, input.repo, orgId)
            },
          }),
        }
      : undefined

    // Instantiated per-call rather than module-level: the model itself is
    // resolved per-org by chatModel() (mock mode, org-configured provider,
    // included platform usage — see lib/ai/models.ts), so there is
    // no single Agent instance that would be valid across orgs.
    const supportAgent = new Agent({
      id: 'support-agent',
      name: 'support-agent',
      instructions: system,
      // chatModel() returns the real 'ai' package's LanguageModel — runtime
      // compatible with Mastra (Mastra just calls doGenerate/doStream), but
      // @mastra/core vendors its own copy of the @ai-sdk/provider types with
      // branded `unique symbol` fields, so the two structurally-identical
      // types don't unify nominally. Cast at this one boundary.
      model: (await chatModel(DEFAULT_CHAT_MODEL, orgId)) as MastraModelConfig,
      tools,
    })

    const { text } = await supportAgent.generate(messages, {
      maxSteps: MAX_DRAFT_STEPS,
      // Without this, a model still searching on the last step leaves the
      // draft empty: the run stops on a tool call and nothing is written.
      prepareStep: ({ stepNumber }) =>
        stepNumber === MAX_DRAFT_STEPS - 1 ? { toolChoice: 'none' as const } : undefined,
    })

    logger.info('agent answer generated', { module: MOD, ticketId, durationMs: Date.now() - t0 })
    if ((await updateTicketAIDraft(ticketId, text)) === false) return
    // The draft is written, so the articles it was grounded on count as used.
    await countArticleUsage(orgId, priorAnswers)
    await recordAnswerSources({ orgId, answerId, ticketId, surface: 'ticket', outcome: 'generated', context: priorAnswers })

    let assessment
    try {
      assessment = await assessAnswer(question, text, orgId, [
        ...priorAnswers.map((p) => ({ question: p.summary, answer: p.answer })),
        ...evidence.entries(),
      ])
    } catch (err) {
      logger.error('assessment failed — defaulting to human review', { module: MOD, ticketId, error: err })
      assessment = { confidence: 0, answered_fully: false, language_confirmed: false, reasoning: 'Assessment failed; routed to human review.' }
    }

    // autoDeflectEnabled is computed once at the top of runAIAgent — see the
    // comment there. GitHub's confidence threshold has no per-repo column,
    // so it always falls back to the platform-wide AUTO_DEFLECT_THRESHOLD.
    const threshold = integration?.confidence_threshold ?? AUTO_DEFLECT_THRESHOLD
    const meetsConfidenceBar = shouldAutoDeflect(assessment, threshold)
    // Good enough to send, except that the reviewer could not confirm it is in
    // the customer's language. Recorded even when the channel would not have
    // sent it, because it is about the draft a person is about to approve.
    const heldForLanguage = !meetsConfidenceBar && shouldAutoDeflect({ ...assessment, language_confirmed: true }, threshold)
    // Held for review: confident, and the channel would have sent it, but the
    // draft used repository code.
    const heldForRepository = meetsConfidenceBar && autoDeflectEnabled && usedRepository
    const wantsAutoDeflect = meetsConfidenceBar && autoDeflectEnabled && !usedRepository
    const pct = Math.round(assessment.confidence * 100)

    const assessmentFields = {
      ticketId,
      confidence: assessment.confidence,
      answeredFully: assessment.answered_fully,
      reasoning: assessment.reasoning,
      model: ASSESS_MODEL,
      heldReason: heldByCanary && meetsConfidenceBar
        ? ('canary_failing' as const)
        : heldForRepository
          ? ('repo_grounded' as const)
          : heldForLanguage
            ? ('language_unconfirmed' as const)
            : null,
    }

    // Only the auto-deflect path counts against the plan's monthly limit, so
    // only it needs the atomic check-and-write. A non-deflected assessment
    // isn't racing anything and can just be saved directly.
    const sent = wantsAutoDeflect
      ? await sendUnlessHandled(ticketId, orgId, async () => {
          const withinLimit = await reserveAutoDeflect(orgId, (tx, allowed) =>
            saveAssessment({ ...assessmentFields, autoDeflected: allowed }, tx)
          )
          if (!withinLimit) return { withinLimit, result: REJECTED }
          const message = `${text}\n\n*React 👍 / 👎 if this helped. A team member will follow up if not.*`
          const result = await dispatch(channelId, message, orgId, platform, ticketId, slackChannelId, slackThreadTs, replyToMessageId).catch((err) => {
            logger.warn('automatic answer failed to send', { module: MOD, ticketId, orgId, platform, error: err })
            return UNKNOWN
          })
          await recordPostedReply(ticketId, result, text)
          // Recorded while the draft is still being sent, so it can't land after
          // a person has recorded the moderator's decision.
          if (result.outcome === 'queued') {
            await markSendUnconfirmed(ticketId, 'send_queued').catch((err) => {
              logger.warn('could not record that the answer waits for a moderator', { module: MOD, ticketId, orgId, error: err })
            })
          }
          return { withinLimit, result }
        })
      : null
    const autoDeflect = sent ? sent.withinLimit : false
    if (!sent) await saveAssessment({ ...assessmentFields, autoDeflected: false })
    // A person approved, edited or dismissed the draft while it was being
    // scored. The score is kept, but the customer gets nothing more.
    const handledByPerson = sent === false
      || (!autoDeflect && !(await claimAIDraftTransition(ticketId, orgId, ['posted'], 'needs_human')))

    if (sent && !autoDeflect) {
      logger.warn('deflection limit reached — routing to human review', { module: MOD, ticketId, orgId })
    }

    logger.info('assessment complete', { module: MOD, ticketId, confidence: pct, autoDeflect })

    if (handledByPerson) {
      logger.info('a person handled the draft while it was scored', { module: MOD, ticketId, orgId })
    } else if (sent && sent.withinLimit) {
      const { result } = sent
      if (result.outcome === 'sent') {
        await createNotification('ai_draft_ready', `Auto-answered (${pct}%) — ticket #${orgTicketNumber}`, ticketId, orgId)

        // Post CSAT prompt as follow-up and store its message ID
        const csatPrompt = `*How would you rate this answer?*\n1️⃣ 2️⃣ 3️⃣ 4️⃣ 5️⃣\n_(React with a number to rate)_`
        const csatMessageId = confirmedMessageId(
          await dispatch(channelId, csatPrompt, orgId, platform, ticketId, slackChannelId, slackThreadTs, replyToMessageId)
        )
        if (csatMessageId) await mapCsatMessage(csatMessageId, ticketId)

        logger.info('auto-deflected', { module: MOD, ticketId, confidence: pct, platform })
      } else if (result.outcome === 'queued') {
        // The customer can't see it until a moderator approves it, so there is
        // nothing to rate yet and it isn't announced as answered.
        await createNotification('ai_draft_ready', `Automatic answer (${pct}%) is waiting for a moderator to approve it — ticket #${orgTicketNumber}`, ticketId, orgId)
        logger.info('automatic answer held for a moderator', { module: MOD, ticketId, orgId, confidence: pct, platform })
      } else {
        // No id back means the answer isn't confirmed as delivered. It may
        // still have arrived (a timeout, or the first part of a long Discord
        // answer), so nothing is resent here: the draft goes to a person, who
        // is asked to look at the conversation before sending it.
        await markSendUnconfirmed(ticketId)
        await handOverUnconfirmedAnswer(ticketId, orgId, orgTicketNumber)
        logger.warn('automatic answer not confirmed as posted — routed to human', { module: MOD, ticketId, orgId, confidence: pct, platform })
      }
    } else {
      // Two distinct reasons an answer didn't auto-post: it genuinely wasn't
      // confident enough, or it was confident enough but the org hasn't
      // turned Automatic Deflections on for this platform yet. Label these
      // differently on the dashboard — a staff member seeing "92% confidence,
      // needs review" when the answer would have cleared the bar is
      // confusing; "ready to send, just waiting on the toggle" isn't.
      const heldByToggleOnly = meetsConfidenceBar && !autoDeflectEnabled
      const notificationText = heldByToggleOnly
        ? heldByCanary
          ? `Ready to send (${pct}%) — held while a canary question is failing — ticket #${orgTicketNumber}`
          : `Ready to send (${pct}%) — Automatic replies is off — ticket #${orgTicketNumber}`
        : heldForRepository
          ? `Ready to send (${pct}%) — used repository code, so it waits for review — ticket #${orgTicketNumber}`
          : heldForLanguage
            ? `Needs human review (${pct}%) — the draft may be in the wrong language — ticket #${orgTicketNumber}`
            : `Needs human review (${pct}%) — ticket #${orgTicketNumber}`
      await createNotification('ai_draft_ready', notificationText, ticketId, orgId)
      await postNeedsHumanReview(
        ticketId,
        channelId,
        orgId,
        platform,
        text,
        escalationRoleId,
        // No confidence percentage here — this reason text is appended
        // straight into the customer-visible message by
        // formatEscalationMention, and AI confidence is an internal metric,
        // not something a customer should ever read.
        'this question needs human review',
        slackChannelId,
        slackThreadTs,
        false, // never post the unreviewed AI draft publicly — a generic ack goes out instead, see postNeedsHumanReview's doc comment
        // The channel's own setting, not autoDeflectEnabled: an answer held by
        // the canary hold still gets the generic ack rather than silence.
        channelAutoDeflect, // Automatic Deflections off means no channel post at all, not even the generic ack
        undefined,
        replyToMessageId
      )
      logger.info('routed to human review — draft held for approval, generic ack sent instead', { module: MOD, ticketId, confidence: pct, platform, escalated: !!escalationRoleId, heldByToggleOnly, heldForRepository, heldForLanguage })
    }

    // The draft was recorded as generated above and the reply (or the hold for
    // review) has gone out, so check how well the supplied articles support it.
    // Scheduled, never awaited: it runs afterwards and cannot change the draft,
    // the confidence score or auto-deflection.
    scheduleSourceSupport({ orgId, answerId, surface: 'ticket', question, answer: text, context: priorAnswers })

    // Nothing in the KB or the team's prior answers covered this question, so
    // queue it for a person to turn into an article. Runs after the reply is
    // out, so it can never delay an answer. The draft only rides along when
    // the grader judged it a full answer; otherwise the reviewer writes one.
    if (priorAnswers.length === 0) {
      await captureUnansweredQuestion({
        orgId,
        source: 'ticket',
        question,
        answer: assessment.answered_fully ? text : '',
        ticketId,
        confidence: assessment.confidence,
      })
    }
  } catch (err) {
    if (err instanceof NoAIProviderConfiguredError) {
      // No draft attempted — the ticket still exists (ingestion never
      // depended on this), it just needs a human, with a clear reason
      // instead of silently going stale.
      await updateTicketAIDraftStatus(ticketId, 'needs_human', undefined, err.skipReason)
      await createNotification(
        'ai_draft_ready',
        `AI answer skipped for ticket #${orgTicketNumber} — open the ticket to see why`,
        ticketId,
        orgId
      )
      logger.warn('no AI provider configured — skipped drafting, routed to human', { module: MOD, ticketId, orgId })
      return
    }
    // If the draft was already recorded as generated this is a no-op; if the
    // generation itself failed, record what was supplied with the outcome failed.
    await recordAnswerSources({ orgId, answerId, ticketId, surface: 'ticket', outcome: 'failed', context: priorAnswers })
    logger.error('agent failed', { module: MOD, ticketId, error: err })
    // An error a retry cannot fix, or the last of the sweep's retries, hands
    // the ticket to a person; otherwise it stays pending for the next retry.
    // A no-op when the draft was already written before the error.
    await recordAIDraftFailure({ ticketId, orgId, orgTicketNumber, error: err })
  }
}
