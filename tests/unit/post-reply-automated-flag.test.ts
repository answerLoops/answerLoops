import { describe, it, expect, vi, beforeEach } from 'vitest'

// postReply is the one place every channel reply goes through. For email it
// must hand its trailing `automated` argument to sendEmailReply unchanged,
// because the email automated reply limit counts only replies recorded as
// automated. It defaults to false, so the team's own sends and approvals
// never count.

const { sendEmailReply } = vi.hoisted(() => ({
  sendEmailReply: vi.fn(
    async (_channelId: string, _content: string, _orgId: number, _ticketId?: number, _automated?: boolean) =>
      '<sent@example.com>'
  ),
}))

vi.mock('@/lib/email/reply', () => ({ sendEmailReply }))
vi.mock('@/lib/discord/send', () => ({ sendToChannel: vi.fn() }))
vi.mock('@/lib/slack/send', () => ({ sendToSlackChannel: vi.fn() }))
vi.mock('@/lib/telegram/send', () => ({ sendToTelegramChat: vi.fn() }))
vi.mock('@/lib/google-chat/send', () => ({ sendToGoogleChatSpace: vi.fn() }))
vi.mock('@/lib/discourse/send', () => ({ postToDiscourseTopic: vi.fn() }))
vi.mock('@/lib/circle/send', () => ({ postToCirclePost: vi.fn() }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))

describe('postReply forwards the automated flag for email', () => {
  beforeEach(() => vi.clearAllMocks())

  it('passes automated = true through to sendEmailReply', async () => {
    const { postReply } = await import('@/lib/channels/post-reply')

    const result = await postReply('customer@example.com', 'the answer', 3, 'email', 11, undefined, undefined, undefined, true)

    expect(result).toBe('<sent@example.com>')
    expect(sendEmailReply).toHaveBeenCalledTimes(1)
    expect(sendEmailReply).toHaveBeenCalledWith('customer@example.com', 'the answer', 3, 11, true)
  })

  it('passes automated = false when the caller leaves it out', async () => {
    const { postReply } = await import('@/lib/channels/post-reply')

    await postReply('customer@example.com', 'the answer', 3, 'email', 11)

    expect(sendEmailReply).toHaveBeenCalledTimes(1)
    expect(sendEmailReply).toHaveBeenCalledWith('customer@example.com', 'the answer', 3, 11, false)
  })

  it('passes automated = false when the caller sets it explicitly', async () => {
    const { postReply } = await import('@/lib/channels/post-reply')

    await postReply('customer@example.com', 'the answer', 3, 'email', 11, undefined, undefined, undefined, false)

    expect(sendEmailReply).toHaveBeenCalledWith('customer@example.com', 'the answer', 3, 11, false)
  })
})
