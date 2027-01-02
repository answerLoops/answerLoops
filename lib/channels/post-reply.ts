import { githubReference } from '@/lib/github/reference'
import { logger } from '@/lib/logger'
import { sendToChannel } from '@/lib/discord/send'
import { sendToSlackChannel } from '@/lib/slack/send'
import { sendToTelegramChat } from '@/lib/telegram/send'
import { telegramReplyTarget } from '@/lib/telegram/message-id'
import { sendEmailReply } from '@/lib/email/reply'
import { sendToGoogleChatSpace } from '@/lib/google-chat/send'
import { postToDiscourseTopic } from '@/lib/discourse/send'
import { postToCirclePost } from '@/lib/circle/send'
import { circleMessageId } from '@/lib/circle/client'
import { failedWithError, failedWithStatus, REJECTED, sentAs, type SendResult } from '@/lib/channels/send-result'

const MOD = 'channels/post-reply'

export type Platform = 'discord' | 'slack' | 'telegram' | 'email' | 'github' | 'mcp' | 'google_chat' | 'discourse' | 'circle'

// Single per-platform send dispatch, shared by every caller that delivers a
// reply to a customer channel: the auto-deflect path (lib/ai/agent.ts), the
// staff manual-reply box, and the Approve/Edit draft actions
// (lib/actions/tickets.ts). Previously each of those three call sites had
// its own hand-rolled (and differently incomplete) copy of this switch.
export async function postReply(
  channelId: string,
  content: string,
  orgId: number,
  platform: Platform,
  ticketId?: number,
  // Slack-only: the *real* channel id and (if this is a thread reply) the
  // thread's ts, kept separate from `channelId` above. `channelId` there is
  // "thread id if in a thread, else channel id" — correct for Discord,
  // which posts into a thread using the thread's own id as the channel
  // param, but wrong for Slack, which always needs the real channel id in
  // `channel` plus thread_ts as its own field. See lib/slack/send.ts.
  slackChannelId?: string,
  slackThreadTs?: string,
  // Slack and Discord: the customer's own message, given only when the ticket
  // has no thread. The reply goes under it (a Slack thread on that message, a
  // Discord reply to it) rather than as a new message in the channel, so the
  // conversation stays in one place.
  replyToMessageId?: string,
  // True when answerLoops sends this by itself (the auto-deflect path), not a
  // team member sending or approving it. Email records it, so its automated
  // reply limit counts only these.
  automated = false,
  // Discord-only: the escalation role this message is meant to notify.
  mentionRoleId?: string
): Promise<SendResult> {
  if (platform === 'slack') return sendToSlackChannel(slackChannelId ?? channelId, content, orgId, slackThreadTs ?? replyToMessageId)
  if (platform === 'google_chat') {
    // channelId here is "thread id if in a thread, else space id" (the
    // Discord-style convention every caller already passes) — a Google Chat
    // thread resourceName is `spaces/X/threads/Y`, so the space name is
    // recoverable as its own prefix without a third parameter like Slack
    // needs for the same channel-vs-thread distinction.
    const isThread = channelId.includes('/threads/')
    const spaceName = isThread ? channelId.split('/threads/')[0] : channelId
    return sendToGoogleChatSpace(spaceName, content, isThread ? channelId : undefined)
  }
  if (platform === 'telegram') {
    // A thread is stored as telegram:<chat>:<message>, not a chat id: send to
    // that chat, as a reply to that message (lib/telegram/message-id.ts).
    const { chatId, replyToMessageId } = telegramReplyTarget(channelId)
    return sendToTelegramChat(chatId, content, orgId, replyToMessageId)
  }
  // channelId here is the Discourse topic id — every caller passes
  // `threadId ?? channelId` and the ingest route sets threadId to the topic
  // id, so a reply is always a new post appended to that topic.
  if (platform === 'discourse') return postToDiscourseTopic(channelId, content, orgId)
  if (platform === 'email') return sendEmailReply(channelId, content, orgId, ticketId, automated)
  // MCP-created tickets have no live channel to post into — the draft is
  // saved separately and surfaced via the ticket itself (get_tickets tool /
  // dashboard), not pushed anywhere.
  if (platform === 'mcp') return REJECTED
  // channelId here is the Circle post id (the webhook sets threadId to the
  // post id), so a reply is a new comment on that post. The comment id comes
  // back in the webhook's own message id form: callers store it on the ticket,
  // and that is how the webhook recognises the comment when Circle sends it
  // back through the "Posted a comment" Workflow.
  if (platform === 'circle') {
    const result = await postToCirclePost(channelId, content, orgId)
    return result.outcome === 'sent' ? sentAs(circleMessageId('comment', result.messageId)) : result
  }
  // GitHub has no channelId-shaped destination (it needs owner/repo/issue
  // number, not a channel id + optional thread) — callers must branch to
  // postReplyToGithub below instead of calling this function. Explicit
  // no-op rather than falling through to sendToChannel below, which is
  // Discord-specific and would either silently no-op (no Discord
  // integration configured) or 404 against Discord's API using an
  // "owner/repo" string as a channel id.
  if (platform === 'github') return REJECTED
  return sendToChannel(channelId, content, orgId, replyToMessageId, mentionRoleId)
}

// Google Chat's own client shows "[App] is not responding" to everyone in
// the thread whenever the app receives a message and sends nothing back at
// all — unlike Slack/Discord, where silence is just silence, this reads as
// a broken integration to the customer even when the ticket was created and
// triaged correctly behind the scenes. Confirmed against Google's docs:
// there's no documented way to acknowledge an event without this indicator
// appearing other than actually sending a message, and returning an empty
// `{}` (the documented no-op response) is exactly what triggers it.
//
// Every silent path in the ingest/agent pipeline (Automatic Deflections
// off, a thread reply that doesn't re-trigger the AI) calls this after
// deciding not to send real content, so Google Chat specifically still
// gets a neutral receipt. It carries zero information about the ticket —
// no AI draft text, no confidence score, nothing that could read as an
// unsupervised answer — it exists purely to satisfy Chat's UI. Every other
// platform no-ops here, since they don't have this quirk.
export async function sendKeepAlive(platform: Platform, channelId: string, orgId: number): Promise<void> {
  if (platform !== 'google_chat') return
  try {
    await postReply(channelId, '👍', orgId, platform)
  } catch (err) {
    logger.warn('Google Chat keep-alive receipt failed', { module: MOD, error: err })
  }
}

// GitHub's equivalent of postReply above: a comment on the issue, pull
// request or discussion the ticket belongs to. Kept as a separate function
// rather than overloading postReply's channelId param a fifth way (it already
// does double duty as "thread-id-or-channel-id" for Discord/Slack/Google Chat).
//
// Where it goes comes from githubReference(), the same reading the ticket
// screen uses for its owner/repo#N link: a ticket opened by a comment names
// its issue, pull request or discussion through its thread id, never through
// the comment's own id. Issues and pull requests take the comment through the
// REST issues API; discussions only through GraphQL, which needs the app's
// Discussions permission to be Read & write.
export async function postReplyToGithub(
  ticket: { source_channel_id: string | null; source_message_id: string | null; source_thread_id?: string | null },
  body: string,
  orgId: number
): Promise<SendResult> {
  const target = githubReference(ticket)
  if (!target) return REJECTED
  const { owner, repo, number } = target

  // Set right before the request that posts: a failure on the way there
  // (finding the repository, getting a token) posted nothing.
  let posting = false
  try {
    const { getRepoByOwnerAndName } = await import('@/lib/db/queries/github')
    const { getInstallationOctokitById } = await import('@/lib/github/app')
    const repoRecord = await getRepoByOwnerAndName(owner, repo)
    if (!repoRecord || repoRecord.org_id !== orgId) return REJECTED
    const octokit = await getInstallationOctokitById(repoRecord.installation_id)
    if (target.kind === 'discussion') {
      const discussionId = await findDiscussionId(octokit, owner, repo, number)
      if (!discussionId) return REJECTED
      posting = true
      return await postDiscussionComment(octokit, discussionId, body)
    }
    // Octokit would get the token as part of the post. Asking first keeps a
    // failure here apart from one that may have posted. It is kept for the post.
    await octokit.auth({ type: 'installation' })
    posting = true
    const { data } = await octokit.rest.issues.createComment({ owner, repo, issue_number: number, body })
    return sentAs(data.id)
  } catch (err) {
    logger.warn('failed to post to github', { module: MOD, kind: target.kind, error: err })
    return posting ? githubFailure(err) : REJECTED
  }
}

const DISCUSSION_ID_QUERY = `
  query($owner: String!, $repo: String!, $number: Int!) {
    repository(owner: $owner, name: $repo) { discussion(number: $number) { id } }
  }
`

const ADD_DISCUSSION_COMMENT = `
  mutation($discussionId: ID!, $body: String!) {
    addDiscussionComment(input: { discussionId: $discussionId, body: $body }) { comment { databaseId } }
  }
`

type InstallationOctokit = Awaited<ReturnType<typeof import('@/lib/github/app').getInstallationOctokitById>>

/**
 * Octokit's errors carry a status. It uses 500 when there was no response at
 * all (a timeout, a dropped connection), which is 'unknown' like a real 500.
 */
function githubFailure(err: unknown): SendResult {
  const status = (err as { status?: unknown } | null)?.status
  return typeof status === 'number' ? failedWithStatus(status) : failedWithError(err)
}

async function findDiscussionId(octokit: InstallationOctokit, owner: string, repo: string, number: number): Promise<string | null> {
  const { githubGraphql } = await import('@/lib/github/graphql')
  const found = await githubGraphql<{ repository: { discussion: { id: string } | null } | null }>(octokit, DISCUSSION_ID_QUERY, {
    owner,
    repo,
    number,
  })
  return found.repository?.discussion?.id ?? null
}

async function postDiscussionComment(octokit: InstallationOctokit, discussionId: string, body: string): Promise<SendResult> {
  const { githubGraphql } = await import('@/lib/github/graphql')
  const added = await githubGraphql<{ addDiscussionComment: { comment: { databaseId: number } | null } | null }>(
    octokit,
    ADD_DISCUSSION_COMMENT,
    { discussionId, body }
  )
  return sentAs(added.addDiscussionComment?.comment?.databaseId)
}
