import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { SendResult } from '@/lib/channels/send-result'

// lib/actions/tickets.ts's postReplyAction and updateAIDraftAction's
// approve/edit branches all route through one shared sendReply() helper
// (lib/channels/post-reply.ts) as of the Automatic Deflections toggle.
// Before this, `approve` only ever sent anything for GitHub — every other
// platform updated the DB status and sent nothing — and `edit` had the same
// gap for slack/telegram/email specifically (github/google_chat/discord
// were already wired). These tests cover both previously-broken paths now
// actually delivering, across every platform.

const {
  sendToSlackChannel,
  sendToTelegramChat,
  sendEmailReply,
  sendToChannel,
  postToDiscourseTopic,
  postToCirclePost,
  createComment,
  getRepoByOwnerAndName,
  getTicketById,
  claimAIDraftTransition,
  restoreAIDraftClaim,
  finishAIDraftSend,
  recordAnswerLoopsReply,
  auth,
  githubGraphql,
} = vi.hoisted(() => ({
  sendToSlackChannel: vi.fn(async (_channel: string, _content: string, _orgId: number, _threadTs?: string): Promise<SendResult> => ({ outcome: 'sent' as const, messageId: 'slack-msg-id' })),
  sendToTelegramChat: vi.fn(async (_channelId: string, _content: string, _orgId: number): Promise<SendResult> => ({ outcome: 'sent' as const, messageId: 'telegram-msg-id' })),
  sendEmailReply: vi.fn(async (_channelId: string, _content: string, _orgId: number, _ticketId?: number): Promise<SendResult> => ({ outcome: 'sent' as const, messageId: 'email-msg-id' })),
  sendToChannel: vi.fn(async (_channelId: string, _content: string, _orgId: number): Promise<SendResult> => ({ outcome: 'sent' as const, messageId: 'discord-msg-id' })),
  postToDiscourseTopic: vi.fn(async (_topicId: string, _content: string, _orgId: number): Promise<SendResult> => ({ outcome: 'sent' as const, messageId: 'discourse-post-id' })),
  postToCirclePost: vi.fn(async (_postId: string, _content: string, _orgId: number): Promise<SendResult> => ({ outcome: 'sent' as const, messageId: '777' })),
  createComment: vi.fn(async (_params: { owner: string; repo: string; issue_number: number; body: string }) => ({ data: { id: 999 } })),
  getRepoByOwnerAndName: vi.fn(async () => ({ id: 1, org_id: 3, installation_id: 42 })),
  githubGraphql: vi.fn(),
  getTicketById: vi.fn(),
  claimAIDraftTransition: vi.fn(),
  restoreAIDraftClaim: vi.fn(async () => true),
  finishAIDraftSend: vi.fn(async () => true),
  recordAnswerLoopsReply: vi.fn(async (_ticketId: number, _content: string, _input?: { messageId?: string }) => true),
  auth: vi.fn(async () => ({ orgId: 3, user: { id: '1' } })),
}))

vi.mock('@/auth', () => ({ auth }))
vi.mock('@/lib/auth/org', () => ({
  requireOrgAccess: vi.fn(async () => ({ ok: true, orgId: 3, userId: 1, role: 'owner' })),
}))
vi.mock('@/lib/slack/send', () => ({ sendToSlackChannel }))
vi.mock('@/lib/telegram/send', () => ({ sendToTelegramChat }))
vi.mock('@/lib/email/reply', () => ({ sendEmailReply }))
vi.mock('@/lib/discord/send', () => ({ sendToChannel }))
vi.mock('@/lib/google-chat/send', () => ({ sendToGoogleChatSpace: vi.fn() }))
vi.mock('@/lib/discourse/send', () => ({ postToDiscourseTopic }))
vi.mock('@/lib/circle/send', () => ({ postToCirclePost }))
vi.mock('@/lib/db/queries/github', () => ({ getRepoByOwnerAndName }))
vi.mock('@/lib/github/graphql', () => ({ githubGraphql }))
vi.mock('@/lib/github/app', () => ({
  getInstallationOctokitById: vi.fn(async () => ({ auth: vi.fn(), rest: { issues: { createComment } } })),
}))
vi.mock('@/lib/db/queries/tickets', () => ({
  getTicketById,
  addTicketReply: vi.fn(),
  updateTicketStatus: vi.fn(),
  claimAIDraftTransition,
  restoreAIDraftClaim,
  finishAIDraftSend,
  recordAnswerLoopsReply,
}))
vi.mock('next/cache', () => ({ refresh: vi.fn() }))

function ticket(overrides: Record<string, unknown> = {}) {
  return {
    id: 1,
    org_ticket_number: 1,
    source_platform: 'slack',
    source_channel_id: 'C123',
    source_thread_id: null,
    source_message_id: null,
    ai_draft: 'the approved answer',
    ...overrides,
  }
}

function formData(fields: Record<string, string>): FormData {
  const fd = new FormData()
  for (const [k, v] of Object.entries(fields)) fd.set(k, v)
  return fd
}

// Load these once while the file is collected. Cold-loading them can take
// several seconds on a busy machine, and inside the first test that load
// counts against the test's 5s timeout. Later imports in this file reuse the
// packages loaded here.
await import('@/lib/actions/tickets')
await import('@/lib/db/queries/tickets')

describe('updateAIDraftAction: approve now sends on every platform, not just GitHub', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    // The claim hands back the ticket as it stood when the action won it.
    claimAIDraftTransition.mockImplementation(async (_id: number, _org: number, _from: readonly string[], to: string, newDraft?: string) => {
      const current = await getTicketById()
      return {
        ticket: newDraft !== undefined ? { ...current, ai_draft: newDraft } : current,
        previous: { status: 'posted', draft: current?.ai_draft ?? null, skipReason: null },
        sendingSince: to === 'sending' ? new Date() : null,
      }
    })
  })

  it('approve posts the real draft to Slack (previously sent nothing)', async () => {
    getTicketById.mockResolvedValue(ticket({ source_platform: 'slack' }))
    const { updateAIDraftAction } = await import('@/lib/actions/tickets')

    await updateAIDraftAction(null, formData({ ticketId: '1', action: 'approve' }))

    expect(sendToSlackChannel).toHaveBeenCalled()
    expect(sendToSlackChannel.mock.calls[0][1]).toBe('the approved answer')
  })

  it('approve posts the real draft to Telegram (previously sent nothing)', async () => {
    getTicketById.mockResolvedValue(ticket({ source_platform: 'telegram', source_channel_id: '-100123' }))
    const { updateAIDraftAction } = await import('@/lib/actions/tickets')

    await updateAIDraftAction(null, formData({ ticketId: '1', action: 'approve' }))

    expect(sendToTelegramChat).toHaveBeenCalledWith('-100123', 'the approved answer', 3, undefined)
  })

  it('approve posts the real draft by email (previously sent nothing)', async () => {
    getTicketById.mockResolvedValue(ticket({ source_platform: 'email', source_channel_id: 'sender@example.com' }))
    const { updateAIDraftAction } = await import('@/lib/actions/tickets')

    await updateAIDraftAction(null, formData({ ticketId: '1', action: 'approve' }))

    // A reply a person approved is not counted as automated.
    expect(sendEmailReply).toHaveBeenCalledWith('sender@example.com', 'the approved answer', 3, 1, false)
  })

  it('approve posts a GitHub issue comment via Octokit (already worked, now via the shared module)', async () => {
    getTicketById.mockResolvedValue(ticket({ source_platform: 'github', source_channel_id: 'owner/repo', source_message_id: 'github-issue-owner-repo-42' }))
    const { updateAIDraftAction } = await import('@/lib/actions/tickets')

    await updateAIDraftAction(null, formData({ ticketId: '1', action: 'approve' }))

    expect(createComment).toHaveBeenCalledWith(
      expect.objectContaining({ owner: 'owner', repo: 'repo', issue_number: 42, body: 'the approved answer' })
    )
  })

  it('approve posts the real draft into the Discourse topic (routes channelId = source_thread_id)', async () => {
    getTicketById.mockResolvedValue(
      ticket({ source_platform: 'discourse', source_channel_id: '12', source_thread_id: '345' })
    )
    const { updateAIDraftAction } = await import('@/lib/actions/tickets')

    await updateAIDraftAction(null, formData({ ticketId: '1', action: 'approve' }))

    expect(postToDiscourseTopic).toHaveBeenCalledWith('345', 'the approved answer', 3)
  })

  it('approve never sends for an mcp-originated ticket — no live channel to post into', async () => {
    getTicketById.mockResolvedValue(ticket({ source_platform: 'mcp', source_channel_id: 'mcp-synthetic-id' }))
    const { updateAIDraftAction } = await import('@/lib/actions/tickets')

    await updateAIDraftAction(null, formData({ ticketId: '1', action: 'approve' }))

    expect(sendToSlackChannel).not.toHaveBeenCalled()
    expect(sendToChannel).not.toHaveBeenCalled()
    expect(claimAIDraftTransition).toHaveBeenCalledWith(1, 3, ['posted', 'needs_human'], 'sending', undefined)
  })

  it('approve posts the real draft as a comment on the Circle post (routes channelId = source_thread_id)', async () => {
    getTicketById.mockResolvedValue(
      ticket({ source_platform: 'circle', source_channel_id: '9', source_thread_id: '55' })
    )
    const { updateAIDraftAction } = await import('@/lib/actions/tickets')

    await updateAIDraftAction(null, formData({ ticketId: '1', action: 'approve' }))

    expect(postToCirclePost).toHaveBeenCalledWith('55', 'the approved answer', 3)
    expect(sendToChannel).not.toHaveBeenCalled()
    expect(claimAIDraftTransition).toHaveBeenCalledWith(1, 3, ['posted', 'needs_human'], 'sending', undefined)
    // Kept under the same id the Circle webhook gives the comment when it
    // comes back, so the echo is recognised as answerLoops's own.
    expect(recordAnswerLoopsReply).toHaveBeenCalledWith(1, 'the approved answer', { messageId: 'circle-comment-777' })
  })

  it('approve records nothing when Circle refuses the comment', async () => {
    postToCirclePost.mockRejectedValueOnce(new Error('unavailable'))
    getTicketById.mockResolvedValue(
      ticket({ source_platform: 'circle', source_channel_id: '9', source_thread_id: '55' })
    )
    const { updateAIDraftAction } = await import('@/lib/actions/tickets')

    await updateAIDraftAction(null, formData({ ticketId: '1', action: 'approve' }))

    expect(postToCirclePost).toHaveBeenCalled()
    expect(recordAnswerLoopsReply).not.toHaveBeenCalled()
  })
})

describe('updateAIDraftAction: edit dispatches on slack/telegram/email too (previously only github/google_chat/discord)', () => {
  beforeEach(() => vi.clearAllMocks())

  it('edit posts the new draft to Slack', async () => {
    getTicketById.mockResolvedValue(ticket({ source_platform: 'slack' }))
    const { updateAIDraftAction } = await import('@/lib/actions/tickets')

    await updateAIDraftAction(null, formData({ ticketId: '1', action: 'edit', newDraft: 'a corrected answer' }))

    expect(sendToSlackChannel).toHaveBeenCalled()
    expect(sendToSlackChannel.mock.calls[0][1]).toContain('a corrected answer')
  })

  it('edit posts the new draft to Telegram', async () => {
    getTicketById.mockResolvedValue(ticket({ source_platform: 'telegram', source_channel_id: '-100123' }))
    const { updateAIDraftAction } = await import('@/lib/actions/tickets')

    await updateAIDraftAction(null, formData({ ticketId: '1', action: 'edit', newDraft: 'a corrected answer' }))

    expect(sendToTelegramChat).toHaveBeenCalled()
    expect(sendToTelegramChat.mock.calls[0][1]).toContain('a corrected answer')
  })

  it('edit posts the new draft by email', async () => {
    getTicketById.mockResolvedValue(ticket({ source_platform: 'email', source_channel_id: 'sender@example.com' }))
    const { updateAIDraftAction } = await import('@/lib/actions/tickets')

    await updateAIDraftAction(null, formData({ ticketId: '1', action: 'edit', newDraft: 'a corrected answer' }))

    expect(sendEmailReply).toHaveBeenCalled()
    expect(sendEmailReply.mock.calls[0][1]).toContain('a corrected answer')
  })
})

describe('updateAIDraftAction: a sent answer joins the ticket conversation as answerLoops', () => {
  beforeEach(() => vi.clearAllMocks())

  it('an approved draft is kept under the id the channel gave the post, as the text the customer read', async () => {
    getTicketById.mockResolvedValue(ticket({ source_platform: 'slack' }))
    const { updateAIDraftAction } = await import('@/lib/actions/tickets')
    await updateAIDraftAction(null, formData({ ticketId: '1', action: 'approve' }))
    expect(recordAnswerLoopsReply).toHaveBeenCalledExactlyOnceWith(1, 'the approved answer', { messageId: 'slack-msg-id' })
  })

  it('an edited draft is kept as the edited text, without the channel wrapper', async () => {
    getTicketById.mockResolvedValue(ticket({ source_platform: 'slack' }))
    const { updateAIDraftAction } = await import('@/lib/actions/tickets')
    await updateAIDraftAction(null, formData({ ticketId: '1', action: 'edit', newDraft: 'a corrected answer' }))
    expect(recordAnswerLoopsReply).toHaveBeenCalledExactlyOnceWith(1, 'a corrected answer', { messageId: 'slack-msg-id' })
  })

  it('records nothing when nothing was posted (a channel with no live destination)', async () => {
    getTicketById.mockResolvedValue(ticket({ source_platform: 'mcp', source_channel_id: 'mcp-synthetic-id' }))
    const { updateAIDraftAction } = await import('@/lib/actions/tickets')
    await updateAIDraftAction(null, formData({ ticketId: '1', action: 'approve' }))
    expect(recordAnswerLoopsReply).not.toHaveBeenCalled()
  })

  it('records nothing when posting failed', async () => {
    getTicketById.mockResolvedValue(ticket({ source_platform: 'slack' }))
    sendToSlackChannel.mockRejectedValueOnce(new Error('channel_not_found'))
    const { updateAIDraftAction } = await import('@/lib/actions/tickets')
    await updateAIDraftAction(null, formData({ ticketId: '1', action: 'approve' }))
    expect(recordAnswerLoopsReply).not.toHaveBeenCalled()
  })

  it('does not record an override, which sends nothing', async () => {
    getTicketById.mockResolvedValue(ticket({ source_platform: 'slack' }))
    const { updateAIDraftAction } = await import('@/lib/actions/tickets')
    await updateAIDraftAction(null, formData({ ticketId: '1', action: 'override' }))
    expect(recordAnswerLoopsReply).not.toHaveBeenCalled()
  })

  it('still finishes the action when keeping the reply fails, since the reply already went out', async () => {
    getTicketById.mockResolvedValue(ticket({ source_platform: 'slack' }))
    recordAnswerLoopsReply.mockRejectedValueOnce(new Error('db down'))
    const { updateAIDraftAction } = await import('@/lib/actions/tickets')
    await expect(updateAIDraftAction(null, formData({ ticketId: '1', action: 'approve' }))).resolves.toBeNull()
  })
})

describe('postReplyAction: manual staff reply dispatches through the same shared module', () => {
  beforeEach(() => vi.clearAllMocks())

  it('posts a staff reply to Slack', async () => {
    getTicketById.mockResolvedValue(ticket({ source_platform: 'slack' }))
    const { postReplyAction } = await import('@/lib/actions/tickets')

    await postReplyAction(null, formData({ ticketId: '1', staffName: 'Sarah', content: 'here is the answer' }))

    expect(sendToSlackChannel).toHaveBeenCalled()
    expect(sendToSlackChannel.mock.calls[0][1]).toContain('here is the answer')
  })

  it('posts a staff reply as a comment on the Circle post and keeps the comment id on the reply', async () => {
    getTicketById.mockResolvedValue(ticket({ source_platform: 'circle', source_channel_id: '9', source_thread_id: '55' }))
    const { postReplyAction } = await import('@/lib/actions/tickets')
    const { addTicketReply } = await import('@/lib/db/queries/tickets')

    await postReplyAction(null, formData({ ticketId: '1', staffName: 'Sarah', content: 'here is the answer' }))

    expect(postToCirclePost).toHaveBeenCalledWith('55', expect.stringContaining('here is the answer'), 3)
    expect(addTicketReply).toHaveBeenCalledWith(1, 'Sarah', 'here is the answer', 'circle-comment-777')
  })

  it('posts a staff reply as a GitHub issue comment', async () => {
    getTicketById.mockResolvedValue(ticket({ source_platform: 'github', source_channel_id: 'owner/repo', source_message_id: 'github-issue-owner-repo-42' }))
    const { postReplyAction } = await import('@/lib/actions/tickets')

    await postReplyAction(null, formData({ ticketId: '1', staffName: 'Sarah', content: 'here is the answer' }))

    expect(createComment).toHaveBeenCalledWith(
      expect.objectContaining({ owner: 'owner', repo: 'repo', issue_number: 42, body: expect.stringContaining('here is the answer') })
    )
  })
})

describe('Slack and Discord replies stay with the customer’s message', () => {
  beforeEach(() => vi.clearAllMocks())

  it('Slack: replies in a thread under the customer’s message when the ticket has no thread yet', async () => {
    getTicketById.mockResolvedValue(
      ticket({ source_platform: 'slack', source_channel_id: 'C123', source_thread_id: null, source_message_id: '1732900000.000100' })
    )
    const { postReplyAction } = await import('@/lib/actions/tickets')
    await postReplyAction(null, formData({ ticketId: '1', staffName: 'Sarah', content: 'hi' }))
    expect(sendToSlackChannel).toHaveBeenCalledWith('C123', expect.stringContaining('hi'), 3, '1732900000.000100')
  })

  it('Slack: keeps replying in the thread a ticket already has', async () => {
    getTicketById.mockResolvedValue(
      ticket({ source_platform: 'slack', source_channel_id: 'C123', source_thread_id: '1732800000.000200', source_message_id: '1732800500.000300' })
    )
    const { postReplyAction } = await import('@/lib/actions/tickets')
    await postReplyAction(null, formData({ ticketId: '1', staffName: 'Sarah', content: 'hi' }))
    expect(sendToSlackChannel).toHaveBeenCalledWith('C123', expect.stringContaining('hi'), 3, '1732800000.000200')
  })

  it('Discord: replies to the customer’s message in the channel when the ticket has no thread', async () => {
    getTicketById.mockResolvedValue(
      ticket({ source_platform: 'discord', source_channel_id: '111', source_thread_id: null, source_message_id: '999' })
    )
    const { postReplyAction } = await import('@/lib/actions/tickets')
    await postReplyAction(null, formData({ ticketId: '1', staffName: 'Sarah', content: 'hi' }))
    expect(sendToChannel).toHaveBeenCalledWith('111', expect.stringContaining('hi'), 3, '999')
  })

  it('Discord: posts into the thread or forum post a ticket already has, without a reply reference', async () => {
    getTicketById.mockResolvedValue(
      ticket({ source_platform: 'discord', source_channel_id: '111', source_thread_id: '222', source_message_id: '999' })
    )
    const { postReplyAction } = await import('@/lib/actions/tickets')
    await postReplyAction(null, formData({ ticketId: '1', staffName: 'Sarah', content: 'hi' }))
    expect(sendToChannel).toHaveBeenCalledWith('222', expect.stringContaining('hi'), 3, undefined)
  })
})

describe('GitHub replies reach the issue or pull request the ticket belongs to', () => {
  beforeEach(() => vi.clearAllMocks())

  it('posts on the parent pull request when a comment opened the ticket, never on an "issue" numbered by the comment id', async () => {
    // A comment on pull request #745 opens the ticket: its message id names the
    // comment, and its thread id names the pull request.
    getTicketById.mockResolvedValue(
      ticket({
        source_platform: 'github',
        source_channel_id: 'answerLoops/answerLoops',
        source_message_id: 'github-issue-comment-answerLoops-answerLoops-3594112233',
        source_thread_id: 'github-issue-answerLoops-answerLoops-745',
      })
    )
    const { postReplyAction } = await import('@/lib/actions/tickets')
    const { addTicketReply } = await import('@/lib/db/queries/tickets')
    const result = await postReplyAction(null, formData({ ticketId: '1', staffName: 'Sarah', content: 'thanks for this' }))
    expect(createComment).toHaveBeenCalledTimes(1)
    expect(createComment).toHaveBeenCalledWith(
      expect.objectContaining({ owner: 'answerLoops', repo: 'answerLoops', issue_number: 745, body: expect.stringContaining('thanks for this') })
    )
    expect(addTicketReply).toHaveBeenCalledWith(1, 'Sarah', 'thanks for this', '999')
    expect(result).toEqual({ success: true })
  })

  it('handles an owner or repo with hyphens in its name', async () => {
    getTicketById.mockResolvedValue(
      ticket({
        source_platform: 'github',
        source_channel_id: 'acme-labs/support-docs',
        source_message_id: 'github-issue-comment-acme-labs-support-docs-88',
        source_thread_id: 'github-issue-acme-labs-support-docs-12',
      })
    )
    const { postReplyAction } = await import('@/lib/actions/tickets')
    await postReplyAction(null, formData({ ticketId: '1', staffName: 'Sarah', content: 'hi' }))
    expect(createComment).toHaveBeenCalledWith(expect.objectContaining({ owner: 'acme-labs', repo: 'support-docs', issue_number: 12 }))
  })

  it('posts a discussion reply on the discussion itself, never as an issue comment on whatever shares its number', async () => {
    githubGraphql
      .mockResolvedValueOnce({ repository: { discussion: { id: 'D_kwDO7' } } })
      .mockResolvedValueOnce({ addDiscussionComment: { comment: { databaseId: 555 } } })
    // A comment on discussion #7 opened the ticket.
    getTicketById.mockResolvedValue(
      ticket({
        source_platform: 'github',
        source_channel_id: 'owner/repo',
        source_message_id: 'github-discussion-comment-owner-repo-98765',
        source_thread_id: 'github-discussion-owner-repo-7',
      })
    )
    const { postReplyAction } = await import('@/lib/actions/tickets')
    const result = await postReplyAction(null, formData({ ticketId: '1', staffName: 'Sarah', content: 'hi' }))
    expect(createComment).not.toHaveBeenCalled()
    expect(githubGraphql).toHaveBeenNthCalledWith(1, expect.anything(), expect.stringContaining('discussion(number: $number)'), { owner: 'owner', repo: 'repo', number: 7 })
    expect(githubGraphql).toHaveBeenNthCalledWith(2, expect.anything(), expect.stringContaining('addDiscussionComment'), {
      discussionId: 'D_kwDO7',
      body: expect.stringContaining('hi'),
    })
    expect(result).toEqual({ success: true })
  })

  it('tells staff when GitHub refuses a discussion reply, for example without the Discussions write permission', async () => {
    githubGraphql
      .mockResolvedValueOnce({ repository: { discussion: { id: 'D_kwDO7' } } })
      .mockRejectedValueOnce(Object.assign(new Error('Resource not accessible by integration'), { status: 422 }))
    getTicketById.mockResolvedValue(
      ticket({ source_platform: 'github', source_channel_id: 'owner/repo', source_message_id: 'github-discussion-owner-repo-7' })
    )
    const { postReplyAction } = await import('@/lib/actions/tickets')
    const result = await postReplyAction(null, formData({ ticketId: '1', staffName: 'Sarah', content: 'hi' }))
    expect(createComment).not.toHaveBeenCalled()
    expect(result?.error).toMatch(/could not be posted to GitHub/)
  })

  it('never posts into a repository that belongs to another workspace', async () => {
    getRepoByOwnerAndName.mockResolvedValueOnce({ id: 1, org_id: 99, installation_id: 42 })
    getTicketById.mockResolvedValue(ticket({ source_platform: 'github', source_channel_id: 'owner/repo', source_message_id: 'github-issue-owner-repo-42' }))
    const { postReplyAction } = await import('@/lib/actions/tickets')
    const result = await postReplyAction(null, formData({ ticketId: '1', staffName: 'Sarah', content: 'hi' }))
    expect(createComment).not.toHaveBeenCalled()
    expect(result?.error).toMatch(/could not be posted to GitHub/)
  })
})

describe('a reply that did not reach the person is never shown as sent', () => {
  beforeEach(() => vi.clearAllMocks())

  it('keeps the reply on the ticket and tells staff it was not posted when GitHub refuses it', async () => {
    createComment.mockRejectedValueOnce(Object.assign(new Error('Not Found'), { status: 404 }))
    getTicketById.mockResolvedValue(ticket({ source_platform: 'github', source_channel_id: 'owner/repo', source_message_id: 'github-issue-owner-repo-42' }))
    const { postReplyAction } = await import('@/lib/actions/tickets')
    const { addTicketReply } = await import('@/lib/db/queries/tickets')
    const result = await postReplyAction(null, formData({ ticketId: '1', staffName: 'Sarah', content: 'hi' }))
    expect(addTicketReply).toHaveBeenCalledWith(1, 'Sarah', 'hi', undefined)
    expect(result).toEqual({
      error: 'Saved on the ticket, but it could not be posted to GitHub, so they have not seen it yet. Try again, or reply on GitHub directly.',
    })
  })

  it('says so on every chat platform when it refuses the reply', async () => {
    const cases: [string, Record<string, unknown>, () => void, string][] = [
      ['slack', { source_channel_id: 'C1', source_thread_id: '17.1' }, () => sendToSlackChannel.mockResolvedValueOnce({ outcome: 'rejected' }), 'Slack'],
      ['discord', { source_channel_id: 'D1', source_thread_id: 'T1' }, () => sendToChannel.mockResolvedValueOnce({ outcome: 'rejected' }), 'Discord'],
      ['telegram', { source_channel_id: '-100' }, () => sendToTelegramChat.mockResolvedValueOnce({ outcome: 'rejected' }), 'Telegram'],
      ['discourse', { source_channel_id: '12', source_thread_id: '345' }, () => postToDiscourseTopic.mockResolvedValueOnce({ outcome: 'rejected' }), 'Discourse'],
      ['circle', { source_channel_id: '9', source_thread_id: '55' }, () => postToCirclePost.mockResolvedValueOnce({ outcome: 'rejected' }), 'Circle'],
    ]
    const { postReplyAction } = await import('@/lib/actions/tickets')
    for (const [platform, ids, fail, name] of cases) {
      fail()
      getTicketById.mockResolvedValue(ticket({ source_platform: platform, ...ids }))
      const result = await postReplyAction(null, formData({ ticketId: '1', staffName: 'Sarah', content: 'hi' }))
      expect(result?.error, platform).toBe(
        `Saved on the ticket, but it could not be posted to ${name}, so they have not seen it yet. Try again, or reply on ${name} directly.`
      )
    }
  })

  it('names email plainly when the email could not be sent', async () => {
    sendEmailReply.mockResolvedValueOnce({ outcome: 'rejected' })
    getTicketById.mockResolvedValue(ticket({ source_platform: 'email', source_channel_id: 'help@acme.test', source_thread_id: '<m1@acme.test>' }))
    const { postReplyAction } = await import('@/lib/actions/tickets')
    const result = await postReplyAction(null, formData({ ticketId: '1', staffName: 'Sarah', content: 'hi' }))
    expect(result?.error).toBe('Saved on the ticket, but the email could not be sent, so they have not seen it yet. Try again, or email them directly.')
  })

  it('says the reply may already be there, and never "try again", when the platform did not answer', async () => {
    const cases: [string, Record<string, unknown>, () => void, string][] = [
      ['discourse', { source_channel_id: '12', source_thread_id: '345' }, () => postToDiscourseTopic.mockResolvedValueOnce({ outcome: 'unknown' }), "Discourse didn't confirm this reply"],
      ['slack', { source_channel_id: 'C1', source_thread_id: '17.1' }, () => sendToSlackChannel.mockRejectedValueOnce(new Error('timed out')), "Slack didn't confirm this reply"],
      ['email', { source_channel_id: 'help@acme.test', source_thread_id: '<m1@acme.test>' }, () => sendEmailReply.mockResolvedValueOnce({ outcome: 'unknown' }), "The email provider didn't confirm this reply"],
    ]
    const { postReplyAction } = await import('@/lib/actions/tickets')
    const { addTicketReply } = await import('@/lib/db/queries/tickets')
    for (const [platform, ids, lose, text] of cases) {
      lose()
      getTicketById.mockResolvedValue(ticket({ source_platform: platform, ...ids }))
      const result = await postReplyAction(null, formData({ ticketId: '1', staffName: 'Sarah', content: 'hi' }))
      expect(result?.error, platform).toContain(text)
      expect(result, platform).not.toHaveProperty('success')
      expect(result?.error, platform).not.toMatch(/have not seen it|Try again/)
      expect(addTicketReply, platform).toHaveBeenLastCalledWith(1, 'Sarah', 'hi', undefined)
    }
  })

  it('reports success for an agent-opened ticket, whose replies are only ever saved', async () => {
    getTicketById.mockResolvedValue(ticket({ source_platform: 'mcp', source_channel_id: 'mcp-msg-1' }))
    const { postReplyAction } = await import('@/lib/actions/tickets')
    expect(await postReplyAction(null, formData({ ticketId: '1', staffName: 'Sarah', content: 'hi' }))).toEqual({ success: true })
  })

  it('tells staff their own reply waits for a moderator, instead of asking them to try again', async () => {
    const { addTicketReply } = await import('@/lib/db/queries/tickets')
    postToDiscourseTopic.mockResolvedValueOnce({ outcome: 'queued' })
    getTicketById.mockResolvedValue(ticket({ source_platform: 'discourse', source_channel_id: '12', source_thread_id: '345' }))
    const { postReplyAction } = await import('@/lib/actions/tickets')
    const result = await postReplyAction(null, formData({ ticketId: '1', staffName: 'Sarah', content: 'hi' }))
    expect(result?.error).toBeUndefined()
    expect(result).not.toHaveProperty('success')
    expect(result?.notice).toMatch(/Discourse is holding it for a moderator.*don't send it again/)
    expect(addTicketReply).toHaveBeenCalledWith(1, 'Sarah', 'hi', undefined)
  })

  it('tells staff when an approved or edited draft could not be posted', async () => {
    createComment.mockRejectedValueOnce(Object.assign(new Error('Not Found'), { status: 404 }))
    getTicketById.mockResolvedValue(ticket({ source_platform: 'github', source_channel_id: 'owner/repo', source_message_id: 'github-issue-owner-repo-42' }))
    const { updateAIDraftAction } = await import('@/lib/actions/tickets')
    const approved = await updateAIDraftAction(null, formData({ ticketId: '1', action: 'approve' }))
    expect(approved?.error).toMatch(/could not be posted to GitHub/)
    createComment.mockRejectedValueOnce(Object.assign(new Error('Not Found'), { status: 404 }))
    const edited = await updateAIDraftAction(null, formData({ ticketId: '1', action: 'edit', newDraft: 'better answer' }))
    expect(edited?.error).toMatch(/could not be posted to GitHub/)
    // Overriding a draft sends nothing, so there is nothing to warn about.
    expect(await updateAIDraftAction(null, formData({ ticketId: '1', action: 'override' }))).toBeNull()
  })
})

describe('Telegram replies reach the chat the ticket came from', () => {
  beforeEach(() => vi.clearAllMocks())

  it('sends to the chat, as a reply to the message, when the ticket hangs off a reply thread', async () => {
    // A reply to an untracked message in a group opens a ticket whose thread is
    // the namespaced message it replied to.
    getTicketById.mockResolvedValue(
      ticket({ source_platform: 'telegram', source_channel_id: '-1001234567890', source_thread_id: 'telegram:-1001234567890:45' })
    )
    const { postReplyAction } = await import('@/lib/actions/tickets')
    const result = await postReplyAction(null, formData({ ticketId: '1', staffName: 'Sarah', content: 'hi there' }))
    expect(sendToTelegramChat).toHaveBeenCalledWith('-1001234567890', expect.stringContaining('hi there'), 3, '45')
    expect(result).toEqual({ success: true })
  })

  it('sends to the chat itself when the ticket has no thread', async () => {
    getTicketById.mockResolvedValue(ticket({ source_platform: 'telegram', source_channel_id: '-1001234567890', source_thread_id: null }))
    const { postReplyAction } = await import('@/lib/actions/tickets')
    await postReplyAction(null, formData({ ticketId: '1', staffName: 'Sarah', content: 'hi there' }))
    expect(sendToTelegramChat).toHaveBeenCalledWith('-1001234567890', expect.stringContaining('hi there'), 3, undefined)
  })
})
