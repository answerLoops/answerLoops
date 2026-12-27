// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

const { sync, refresh } = vi.hoisted(() => ({ sync: vi.fn(), refresh: vi.fn() }))
vi.mock('@/lib/actions/github-ticket-activity', () => ({ syncGitHubTicketActivityAction: sync }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }))

import { GitHubPullRequestActivity } from '@/components/tickets/github-pull-request-activity'
import { TicketThread } from '@/components/tickets/ticket-thread'
import type { TicketReply } from '@/types'

const pullRequest = {
  owner: 'answerLoops',
  repo: 'answerLoops',
  number: 944,
  title: 'fix: replace deflection wording with replies in dashboard and docs',
  state: 'merged',
  relationship: 'fixes',
} as const

beforeEach(() => vi.resetAllMocks())
afterEach(cleanup)

describe('GitHubPullRequestActivity', () => {
  it('hides the panel when there are no links and syncing is unavailable', () => {
    const { container } = render(
      <GitHubPullRequestActivity ticketNumber={12} pullRequests={[]} canSync={false} />,
    )
    expect(container).toBeEmptyDOMElement()
    expect(sync).not.toHaveBeenCalled()
  })

  it('shows native pull links, states and relationships without a sync control when unavailable', () => {
    render(
      <GitHubPullRequestActivity
        ticketNumber={12}
        pullRequests={[
          pullRequest,
          { ...pullRequest, number: 975, title: 'References the dashboard cleanup', state: 'open', relationship: 'mentions' },
        ]}
        canSync={false}
      />,
    )

    const closingPull = screen.getByRole('link', { name: /Pull request #944/ })
    expect(closingPull).toHaveAttribute('href', 'https://github.com/answerLoops/answerLoops/pull/944')
    expect(closingPull.closest('li')).not.toBeNull()
    const closingItem = within(closingPull.closest('li')!)
    expect(closingPull).toHaveTextContent(pullRequest.title)
    expect(closingItem.getByText('Merged · Fixes this issue')).toBeVisible()

    const referencingPull = screen.getByRole('link', { name: /Pull request #975/ })
    const referencingItem = within(referencingPull.closest('li')!)
    expect(referencingItem.getByText('Open · References this issue')).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Sync GitHub activity' })).not.toBeInTheDocument()
  })

  it('syncs the workspace ticket once and announces newly found activity', async () => {
    let finish!: (result: { ok: true; pullRequests: number; commentsAdded: number }) => void
    sync.mockReturnValueOnce(new Promise((resolve) => { finish = resolve }))
    const user = userEvent.setup()
    render(<GitHubPullRequestActivity ticketNumber={12} pullRequests={[]} canSync />)

    await user.click(screen.getByRole('button', { name: 'Sync GitHub activity' }))
    const pending = await screen.findByRole('button', { name: 'Syncing…' })
    expect(pending).toBeDisabled()
    expect(sync).toHaveBeenCalledExactlyOnceWith(12)
    await user.click(pending)
    expect(sync).toHaveBeenCalledTimes(1)

    finish({ ok: true, pullRequests: 1, commentsAdded: 3 })
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(/3.*comments?/i))
    expect(screen.getByRole('button', { name: 'Sync GitHub activity' })).toBeEnabled()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('announces a sync failure and lets the manager retry successfully', async () => {
    sync
      .mockResolvedValueOnce({ ok: false, error: 'GitHub activity could not be synced. Try again.' })
      .mockResolvedValueOnce({ ok: true, pullRequests: 1, commentsAdded: 2 })
    const user = userEvent.setup()
    render(<GitHubPullRequestActivity ticketNumber={12} pullRequests={[pullRequest]} canSync />)

    await user.click(screen.getByRole('button', { name: 'Sync GitHub activity' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('GitHub activity could not be synced. Try again.')
    expect(screen.getByRole('link', { name: /Pull request #944/ })).toBeVisible()

    await user.click(screen.getByRole('button', { name: 'Sync GitHub activity' }))
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(/2.*comments?/i))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(sync.mock.calls).toEqual([[12], [12]])
  })
})


describe('GitHub comments in TicketThread', () => {
  const ordinaryReply: TicketReply = {
    id: 1,
    ticket_id: 12,
    staff_name: 'contributor',
    content: 'Comment on the original issue',
    discord_msg_id: null,
    author_role: 'customer',
    source_message_id: 'github-issue-comment-answerLoops-answerLoops-123',
    created_at: '2026-12-23T15:00:00Z',
  }

  const linkedReply: TicketReply = {
    ...ordinaryReply,
    id: 2,
    staff_name: 'aminamos',
    content: 'Thank you for guiding me through all of this',
    source_message_id: 'github-pr-comment:answerLoops/answerLoops#944:issuecomment:8100385204',
    created_at: '2026-12-24T15:00:00Z',
  }

  it('gives only the pull request message a link to its exact GitHub comment', () => {
    const { rerender } = render(
      <TicketThread sourcePlatform="github" replies={[linkedReply, ordinaryReply]} />,
    )

    const [original, linked] = screen.getAllByRole('listitem')
    expect(within(original).getByText('Comment on the original issue')).toBeVisible()
    expect(within(original).queryByRole('link', { name: /View on GitHub/i })).not.toBeInTheDocument()
    expect(within(linked).getByText('aminamos')).toBeVisible()
    expect(within(linked).getByText('Pull request #944')).toBeVisible()
    expect(within(linked).getByRole('link', { name: 'View on GitHub: comment by aminamos on pull request #944' })).toHaveAttribute(
      'href', 'https://github.com/answerLoops/answerLoops/pull/944#issuecomment-8100385204',
    )

    rerender(<TicketThread sourcePlatform="slack" replies={[linkedReply]} />)
    expect(screen.getByText(linkedReply.content)).toBeVisible()
    expect(screen.queryByRole('link', { name: /View on GitHub/i })).not.toBeInTheDocument()
  })
})
