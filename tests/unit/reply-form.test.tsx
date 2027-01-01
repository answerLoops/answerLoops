// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'

const { postReplyAction } = vi.hoisted(() => ({ postReplyAction: vi.fn() }))
vi.mock('@/lib/actions/tickets', () => ({ postReplyAction }))

import { ReplyForm } from '@/components/tickets/reply-form'

describe('ReplyForm', () => {
  it('no longer asks for a name', () => {
    const { container } = render(<ReplyForm ticketId={1} />)
    expect(screen.queryByLabelText('Your name')).toBeNull()
    expect(container.querySelector('input[name="staffName"]')).toBeNull()
  })

  it('says who the reply will be sent as', () => {
    render(<ReplyForm ticketId={1} replyingAs="Sarah Lee" />)
    expect(screen.getByText('Sent as Sarah Lee.')).toBeInTheDocument()
  })

  it('says nothing about a sender when the name is unknown', () => {
    render(<ReplyForm ticketId={1} replyingAs={null} />)
    expect(screen.queryByText(/^Sent as/)).toBeNull()
  })

  it('tells a Circle reviewer the reply is posted as a comment on the Circle post', () => {
    render(<ReplyForm ticketId={1} sourcePlatform="circle" />)
    expect(screen.getByRole('button', { name: 'Send reply to Circle' })).toBeInTheDocument()
    expect(screen.getByText('Posts as a comment on the Circle post')).toBeInTheDocument()
    expect(screen.queryByText(/by hand|doesn't post/)).toBeNull()
  })
})

describe('what the form says after a reply', () => {
  beforeEach(() => vi.clearAllMocks())

  const anySuccess = /^Reply (sent|posted|saved)/

  async function send(sourcePlatform: string, result: unknown) {
    postReplyAction.mockResolvedValueOnce(result)
    const { container } = render(<ReplyForm ticketId={1} sourcePlatform={sourcePlatform} />)
    expect(screen.queryByText(anySuccess)).toBeNull()
    fireEvent.change(screen.getByLabelText('Reply'), { target: { value: 'hi' } })
    await act(async () => {
      fireEvent.submit(container.querySelector('form')!)
    })
    expect(postReplyAction).toHaveBeenCalledTimes(1)
  }

  it.each([
    ['slack', 'Reply sent to Slack!'],
    ['github', 'Reply posted to GitHub!'],
    ['email', 'Reply sent by email!'],
    ['mcp', 'Reply saved!'],
  ])('shows the success message for %s', async (platform, message) => {
    await send(platform, { success: true })
    expect(await screen.findByText(message)).toBeInTheDocument()
  })

  it('shows only the error when the reply was refused or not confirmed', async () => {
    await send('slack', { error: "Slack didn't confirm this reply" })
    expect(await screen.findByText("Slack didn't confirm this reply")).toBeInTheDocument()
    expect(screen.queryByText(anySuccess)).toBeNull()
  })

  it('shows only the notice when the reply waits for a moderator', async () => {
    await send('discourse', { notice: 'Discourse is holding it for a moderator' })
    expect(await screen.findByText('Discourse is holding it for a moderator')).toBeInTheDocument()
    expect(screen.queryByText(anySuccess)).toBeNull()
  })
})
