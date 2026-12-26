// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import { NeedsAttention } from '@/components/dashboard/needs-attention'
import { LocalDate } from '@/components/ui/local-date'

const none = { pastTarget: 0, pendingDrafts: 0, needsReview: 0 }

describe('NeedsAttention', () => {
  it('distinguishes a workspace with no tickets from a team with no outstanding queue items', () => {
    const { rerender } = render(
      <NeedsAttention counts={none} newReplies={null} newReplyCount={0} ticketCount={0} />
    )
    expect(screen.getByText('No tickets yet')).toBeVisible()
    expect(screen.queryByText('You’re caught up')).toBeNull()

    rerender(<NeedsAttention counts={none} newReplies={null} newReplyCount={0} ticketCount={6} />)
    expect(screen.getByText('You’re caught up')).toBeVisible()
    expect(screen.queryByText('No tickets yet')).toBeNull()
  })

  it('keeps new replies and the other active queues in one list', () => {
    render(
      <NeedsAttention
        counts={{ pastTarget: 2, pendingDrafts: 0, needsReview: 4 }}
        newReplyCount={1}
        ticketCount={6}
        newReplies={<button type="button">New replies</button>}
      />
    )
    const region = screen.getByRole('region', { name: 'Needs attention' })
    const queue = within(region).getByRole('list')
    const items = within(queue).getAllByRole('listitem')
    expect(items).toHaveLength(3)
    expect(within(items[0]).getByRole('button', { name: 'New replies' })).toBeVisible()
    expect(within(items[1]).getByRole('link', { name: '2 tickets past a reply or resolution target' })).toHaveAttribute('href', '/tickets?pastTarget=1')
    expect(within(items[2]).getByRole('link', { name: '4 tickets flagged for human review' })).toHaveAttribute('href', '/tickets?needsReview=1')
    expect(screen.queryByText('AI drafts to approve')).toBeNull()
    expect(screen.queryByText('You’re caught up')).toBeNull()
  })

  it('shows new replies even when the other queues are empty', () => {
    render(
      <NeedsAttention
        counts={none}
        newReplyCount={1}
        ticketCount={6}
        newReplies={<button type="button">New replies</button>}
      />
    )
    expect(screen.getByRole('button', { name: 'New replies' })).toBeVisible()
    expect(screen.queryByText('You’re caught up')).toBeNull()
  })

  it('shows the visible queue labels and links to their matching ticket filters', () => {
    render(
      <NeedsAttention
        counts={{ pastTarget: 1, pendingDrafts: 1, needsReview: 1 }}
        newReplyCount={0}
        ticketCount={3}
        newReplies={null}
      />
    )
    const cases = [
      ['Overdue tickets', '1 ticket past a reply or resolution target', '/tickets?pastTarget=1'],
      ['AI drafts to approve', '1 AI draft waiting for approval', '/tickets?pendingDraft=1'],
      ['Tickets flagged for human review', '1 ticket flagged for human review', '/tickets?needsReview=1'],
    ]
    for (const [label, accessibleName, href] of cases) {
      const link = screen.getByRole('link', { name: accessibleName })
      expect(link).toHaveAttribute('href', href)
      expect(within(link).getByText(label)).toBeVisible()
      expect(within(link).getAllByText('1')).toHaveLength(1)
    }
  })
})

describe('LocalDate', () => {
  it('preserves existing date-only and date-time formatting', () => {
    const iso = '2026-12-13T09:00:00.000Z'
    const d = new Date(iso)
    const { rerender } = render(<LocalDate iso={iso} />)
    expect(screen.getByText(d.toLocaleDateString())).toHaveAttribute('dateTime', iso)

    rerender(<LocalDate iso={iso} time />)
    expect(screen.getByText(d.toLocaleString())).toHaveAttribute('dateTime', iso)
  })
})
