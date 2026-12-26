// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import { act, render, screen, within } from '@testing-library/react'
import { renderToString } from 'react-dom/server'
import { hydrateRoot } from 'react-dom/client'
import { NeedsAttention } from '@/components/dashboard/needs-attention'
import { LocalDate } from '@/components/ui/local-date'
import type { Ticket } from '@/types'

const NOW = new Date('2026-12-13T12:00:00.000Z')

const ticket = (over: Partial<Ticket> = {}): Ticket =>
  ({
    id: 1,
    org_ticket_number: 41,
    content: 'How do I export my data?',
    ai_summary: 'Export my data',
    source_author_name: 'tester',
    category: 'how_to',
    status: 'open',
    created_at: '2026-12-01T12:00:00.000Z',
    ...over,
  }) as Ticket

const none = { pastTarget: 0, pendingDrafts: 0, needsReview: 0 }

describe('NeedsAttention', () => {
  it('shows an all-caught-up state only when both counts and open tickets are empty', () => {
    const { rerender } = render(<NeedsAttention counts={none} openTickets={[]} now={NOW} />)
    expect(screen.getByText('All caught up!')).toBeInTheDocument()
    expect(screen.queryByRole('list')).toBeNull()

    rerender(<NeedsAttention counts={{ pastTarget: 1, pendingDrafts: 0, needsReview: 0 }} openTickets={[]} now={NOW} />)
    expect(screen.queryByText('All caught up!')).toBeNull()

    rerender(<NeedsAttention counts={none} openTickets={[ticket()]} now={NOW} />)
    expect(screen.queryByText('All caught up!')).toBeNull()
  })

  it('displays each nonzero count once in the badge with count-free visible labels and full accessible link names', () => {
    render(<NeedsAttention counts={{ pastTarget: 2, pendingDrafts: 0, needsReview: 4 }} openTickets={[]} now={NOW} />)
    const region = screen.getByRole('region', { name: 'Needs attention' })
    const slaLink = within(region).getByRole('link', { name: '2 tickets past a reply or resolution target' })
    const reviewLink = within(region).getByRole('link', { name: '4 tickets flagged for human review' })

    expect(slaLink).toHaveAttribute('href', '/tickets?pastTarget=1')
    expect(within(slaLink).getByText('2')).toBeInTheDocument()
    expect(within(slaLink).getByText('Tickets past a reply or resolution target')).toBeInTheDocument()
    expect(slaLink.textContent).not.toMatch(/2.*2/)

    expect(reviewLink).toHaveAttribute('href', '/tickets?needsReview=1')
    expect(within(reviewLink).getByText('4')).toBeInTheDocument()
    expect(within(reviewLink).getByText('Tickets flagged for human review')).toBeInTheDocument()
    expect(reviewLink.textContent).not.toMatch(/4.*4/)

    expect(screen.queryByText(/AI draft/)).toBeNull()
  })

  it('uses singular accessible names for a count of one without repeating counts in visible labels', () => {
    render(<NeedsAttention counts={{ pastTarget: 1, pendingDrafts: 1, needsReview: 1 }} openTickets={[]} now={NOW} />)
    expect(screen.getByRole('link', { name: '1 ticket past a reply or resolution target' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '1 AI draft waiting for approval' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '1 ticket flagged for human review' })).toBeInTheDocument()

    expect(screen.getByText('Tickets past a reply or resolution target')).toBeInTheDocument()
    expect(screen.getByText('AI drafts waiting for approval')).toBeInTheDocument()
    expect(screen.getByText('Tickets flagged for human review')).toBeInTheDocument()
  })

  it('lists oldest open tickets with heading, ticket links, and attachment-only fallback', () => {
    render(
      <NeedsAttention
        counts={none}
        now={NOW}
        openTickets={[
          ticket(),
          ticket({ id: 2, org_ticket_number: 42, ai_summary: null, content: '[Attachment: image.png] — https://files.slack.com/files-pri/T1-F1/image.png' }),
        ]}
      />
    )
    expect(screen.getByText('Oldest open tickets')).toBeInTheDocument()
    expect(screen.queryByText('Oldest open questions')).toBeNull()
    expect(screen.getByRole('link', { name: /Export my data/ })).toHaveAttribute('href', '/tickets/41')
    expect(screen.getByRole('link', { name: /Shared 1 attachment/ })).toHaveAttribute('href', '/tickets/42')
  })

  it('links View all open to the oldest-first open tickets list', () => {
    render(<NeedsAttention counts={none} openTickets={[]} now={NOW} />)
    expect(screen.getByRole('link', { name: 'View all open →' })).toHaveAttribute('href', '/tickets?status=open&sort=oldest')
  })

  it.each([
    ['a few seconds ago', '2026-12-13T11:59:40.000Z', 'Opened just now', '2026-12-13T11:59:40.000Z'],
    ['future clock skew', '2026-12-13T12:00:30.000Z', 'Opened just now', '2026-12-13T12:00:30.000Z'],
    ['1 minute ago', '2026-12-13T11:59:00.000Z', 'Opened 1 minute ago', '2026-12-13T11:59:00.000Z'],
    ['59 minutes ago', '2026-12-13T11:01:00.000Z', 'Opened 59 minutes ago', '2026-12-13T11:01:00.000Z'],
    ['1 hour ago', '2026-12-13T11:00:00.000Z', 'Opened 1 hour ago', '2026-12-13T11:00:00.000Z'],
    ['3 hours ago', '2026-12-13T09:00:00.000Z', 'Opened 3 hours ago', '2026-12-13T09:00:00.000Z'],
    ['1 day ago', '2026-12-12T12:00:00.000Z', 'Opened 1 day ago', '2026-12-12T12:00:00.000Z'],
    ['14 days ago', '2026-11-29T12:00:00.000Z', 'Opened 14 days ago', '2026-11-29T12:00:00.000Z'],
    ['15 days ago (weeks transition)', '2026-11-28T12:00:00.000Z', 'Opened 2 weeks ago', '2026-11-28T12:00:00.000Z'],
    ['40 days ago', '2026-11-03T12:00:00.000Z', 'Opened 5 weeks ago', '2026-11-03T12:00:00.000Z'],
    ['postgres timestamp without tz', '2026-12-13 09:00:00', 'Opened 3 hours ago', '2026-12-13T09:00:00.000Z'],
  ])('formats opening age and local timestamp for %s', (_label, createdAt, expectedText, expectedIso) => {
    const expectedLocal = new Date(expectedIso).toLocaleString()
    render(<NeedsAttention counts={none} openTickets={[ticket({ created_at: createdAt })]} now={NOW} />)
    const link = screen.getByRole('link', { name: new RegExp(`${expectedText} \\(${expectedLocal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\)`) })
    const timeEl = link.querySelector('time')
    expect(timeEl).not.toBeNull()
    expect(timeEl).toHaveAttribute('dateTime', expectedIso)
    expect(timeEl).toHaveAttribute('title', expectedLocal)
    expect(timeEl?.querySelector('.sr-only')?.textContent).toBe(` (${expectedLocal})`)
  })

  it('hydrates from SSR UTC fallback to local timestamp without hydration warnings', () => {
    const createdAt = '2026-12-13T09:00:00.000Z'
    const element = <NeedsAttention counts={none} openTickets={[ticket({ created_at: createdAt })]} now={NOW} />
    const ssrHtml = renderToString(element)
    expect(ssrHtml).toContain('Dec 13, 2026, 9:00 AM UTC')

    const container = document.createElement('div')
    container.innerHTML = ssrHtml
    document.body.appendChild(container)

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    let root: ReturnType<typeof hydrateRoot> | undefined
    try {
      act(() => {
        root = hydrateRoot(container, element)
      })
      expect(errorSpy).not.toHaveBeenCalled()

      const expectedLocal = new Date(createdAt).toLocaleString()
      const timeEl = container.querySelector('time')
      expect(timeEl).toHaveAttribute('dateTime', createdAt)
      expect(timeEl).toHaveAttribute('title', expectedLocal)
      expect(timeEl?.querySelector('.sr-only')?.textContent).toBe(` (${expectedLocal})`)
    } finally {
      act(() => {
        root?.unmount()
      })
      errorSpy.mockRestore()
      container.remove()
    }
  })

  it('preserves existing LocalDate formatting', () => {
    const iso = '2026-12-13T09:00:00.000Z'
    const d = new Date(iso)
    const { rerender } = render(<LocalDate iso={iso} />)
    expect(screen.getByText(d.toLocaleDateString())).toHaveAttribute('dateTime', iso)

    rerender(<LocalDate iso={iso} time />)
    expect(screen.getByText(d.toLocaleString())).toHaveAttribute('dateTime', iso)
  })
})
