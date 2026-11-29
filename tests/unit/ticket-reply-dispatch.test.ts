import { describe, it, expect, vi, beforeEach } from 'vitest'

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
  updateTicketAIDraftStatus,
  recordAnswerLoopsReply,
  auth,
} = vi.hoisted(() => ({
  sendToSlackChannel: vi.fn(async (_channel: string, _content: string, _orgId: number, _threadTs?: string) => 'slack-msg-id'),
  sendToTelegramChat: vi.fn(async (_channelId: string, _content: string, _orgId: number) => 'telegram-msg-id'),
  sendEmailReply: vi.fn(async (_channelId: string, _content: string, _orgId: number, _ticketId?: number) => 'email-msg-id'),
  sendToChannel: vi.fn(async (_channelId: string, _content: string, _orgId: number) => 'discord-msg-id'),
  postToDiscourseTopic: vi.fn(async (_topicId: string, _content: string, _orgId: number) => 'discourse-post-id'),
  postToCirclePost: vi.fn(async (_postId: string, _content: string, _orgId: number): Promise<string | null> => '777'),
  createComment: vi.fn(async (_params: { owner: string; repo: string; issue_number: number; body: string }) => ({ data: { id: 999 } })),
  getRepoByOwnerAndName: vi.fn(async () => ({ id: 1, org_id: 3, installation_id: 42 })),
  getTicketById: vi.fn(),
  updateTicketAIDraftStatus: vi.fn(),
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
vi.mock('@/lib/github/app', () => ({
  getInstallationOctokitById: vi.fn(async () => ({ rest: { issues: { createComment } } })),
}))
vi.mock('@/lib/db/queries/tickets', () => ({
  getTicketById,
  addTicketReply: vi.fn(),
  updateTicketStatus: vi.fn(),
  updateTicketAIDraftStatus,
  recordAnswerLoopsReply,
}))
vi.mock('@/lib/email/send', () => ({ sendTicketResolvedEmail: vi.fn() }))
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

describe('updateAIDraftAction: approve now sends on every platform, not just GitHub', () => {
  beforeEach(() => vi.clearAllMocks())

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

    expect(sendToTelegramChat).toHaveBeenCalledWith('-100123', 'the approved answer', 3)
  })

  it('approve posts the real draft by email (previously sent nothing)', async () => {
    getTicketById.mockResolvedValue(ticket({ source_platform: 'email', source_channel_id: 'sender@example.com' }))
    const { updateAIDraftAction } = await import('@/lib/actions/tickets')

    await updateAIDraftAction(null, formData({ ticketId: '1', action: 'approve' }))

    expect(sendEmailReply).toHaveBeenCalledWith('sender@example.com', 'the approved answer', 3, 1)
  })

  it('approve posts a GitHub issue comment via Octokit (already worked, now via the shared module)', async () => {
    getTicketById.mockResolvedValue(ticket({ source_platform: 'github', source_channel_id: 'owner/repo', source_message_id: 'github-issue-42' }))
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
    expect(updateTicketAIDraftStatus).toHaveBeenCalledWith(1, 'approved')
  })

  it('approve posts the real draft as a comment on the Circle post (routes channelId = source_thread_id)', async () => {
    getTicketById.mockResolvedValue(
      ticket({ source_platform: 'circle', source_channel_id: '9', source_thread_id: '55' })
    )
    const { updateAIDraftAction } = await import('@/lib/actions/tickets')

    await updateAIDraftAction(null, formData({ ticketId: '1', action: 'approve' }))

    expect(postToCirclePost).toHaveBeenCalledWith('55', 'the approved answer', 3)
    expect(sendToChannel).not.toHaveBeenCalled()
    expect(updateTicketAIDraftStatus).toHaveBeenCalledWith(1, 'approved')
    // Kept under the same id the Circle webhook gives the comment when it
    // comes back, so the echo is recognised as answerLoops's own.
    expect(recordAnswerLoopsReply).toHaveBeenCalledWith(1, 'the approved answer', { messageId: 'circle-comment-777' })
  })

  it('approve records nothing when Circle refuses the comment', async () => {
    postToCirclePost.mockResolvedValueOnce(null)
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
    getTicketById.mockResolvedValue(ticket({ source_platform: 'github', source_channel_id: 'owner/repo', source_message_id: 'github-issue-42' }))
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
