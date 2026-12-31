// @vitest-environment happy-dom
import { act, cleanup, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { SiteImportProgress, type SiteImportJob } from '@/components/kb/site-import-progress'

const empty = { ingested: 0, failed: 0, overCap: 0 }
const running = { status: 'running', progress: 0, total: 0 } satisfies SiteImportJob

describe('website import progress', () => {
  it('reports discovery, reading, and addition as the same job progresses', () => {
    const { rerender } = render(<SiteImportProgress job={{ ...running, phase: 'finding' }} counts={empty} />)
    expect(screen.getByText('Finding pages…')).toBeInTheDocument()

    rerender(<SiteImportProgress job={{ ...running, phase: 'reading', progress: 2, total: 9 }} counts={empty} />)
    expect(screen.queryByText('Finding pages…')).not.toBeInTheDocument()
    expect(screen.getByText('Reading pages · 2 of 9')).toBeInTheDocument()

    rerender(<SiteImportProgress
      job={{ ...running, phase: 'adding', progress: 3, total: 9, currentItem: 'Getting started' }}
      counts={empty}
    />)
    expect(screen.queryByText('Reading pages · 2 of 9')).not.toBeInTheDocument()
    expect(screen.getByText('Adding to knowledge base · 3 of 9 · Getting started')).toBeInTheDocument()
  })

  it('distinguishes the next UTC day from a queued job due later today', () => {
    const now = new Date('2026-12-18T23:50:00Z')
    const queued = { status: 'queued', phase: 'reading', progress: 2, total: 9 } satisfies SiteImportJob
    const { rerender } = render(<SiteImportProgress
      job={{ ...queued, notBefore: '2026-12-19T00:00:00Z' }} counts={empty} now={now}
    />)
    expect(screen.getByText('Waiting until tomorrow to read more pages.')).toBeInTheDocument()

    rerender(<SiteImportProgress
      job={{ ...queued, notBefore: '2026-12-18T23:55:00Z' }} counts={empty} now={now}
    />)
    expect(screen.queryByText('Waiting until tomorrow to read more pages.')).not.toBeInTheDocument()
  })

  it('updates a queued job at UTC midnight while the progress stays mounted', () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-12-18T23:59:59Z'))
      render(<SiteImportProgress
        job={{ status: 'queued', progress: 2, total: 9, notBefore: '2026-12-19T00:00:00Z' }}
        counts={empty}
      />)
      expect(screen.getByText('Waiting until tomorrow to read more pages.')).toBeInTheDocument()

      act(() => vi.advanceTimersByTime(1000))

      expect(screen.queryByText('Waiting until tomorrow to read more pages.')).not.toBeInTheDocument()
      expect(screen.getByText('Queued…')).toBeInTheDocument()
    } finally {
      cleanup()
      vi.useRealTimers()
    }
  })

  it('shows the delayed message five minutes after a scheduled job becomes due', () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-12-18T10:09:59Z'))
      render(<SiteImportProgress
        job={{
          status: 'queued',
          progress: 0,
          total: 0,
          queuedAt: '2026-12-18T10:00:00Z',
          notBefore: '2026-12-18T10:05:00Z',
        }}
        counts={empty}
      />)
      expect(screen.queryByText(/taking longer than expected/)).not.toBeInTheDocument()

      act(() => vi.advanceTimersByTime(1000))

      expect(screen.getByText(/taking longer than expected/)).toBeInTheDocument()
    } finally {
      cleanup()
      vi.useRealTimers()
    }
  })

  it('reports imported articles, failed pages and capacity exclusions separately', () => {
    render(<SiteImportProgress
      job={{ status: 'succeeded', progress: 11, total: 11, syncedCount: 22 }}
      counts={{ ingested: 6, failed: 2, overCap: 3 }}
    />)
    expect(screen.getByText('Imported 22 articles from 6 pages.')).toBeInTheDocument()
    expect(screen.getByText('2 pages could not be read.')).toBeInTheDocument()
    expect(screen.getByText('3 pages did not fit because the knowledge base is full.')).toBeInTheDocument()
  })

  it('shows a stopped job as terminal even when it has a future due date', () => {
    render(<SiteImportProgress
      job={{ status: 'cancelled', progress: 3, total: 11, notBefore: '2026-12-20T00:00:00Z' }}
      counts={empty}
      now={new Date('2026-12-18T00:00:00Z')}
    />)
    expect(screen.getByText('Stopped')).toBeInTheDocument()
    expect(screen.queryByText('Waiting until tomorrow to read more pages.')).not.toBeInTheDocument()
  })

  it('renders the current page as plain text', () => {
    const currentItem = '<img src="marker.png">'
    const { container } = render(<SiteImportProgress
      job={{ ...running, phase: 'adding', progress: 1, total: 2, currentItem }}
      counts={empty}
    />)
    expect(container).toHaveTextContent(currentItem)
    expect(container.querySelector('img')).toBeNull()
  })
})

it('offers a single-page next step only after a queued import is overdue', () => {
  const queuedAt = '2026-12-31T10:00:00.000Z'
  const job = { status: 'queued' as const, progress: 0, total: 0, queuedAt }
  const counts = { ingested: 0, failed: 0, overCap: 0 }
  const now = new Date('2026-12-31T10:06:00.000Z')
  const { rerender } = render(<SiteImportProgress job={{ ...job, notBefore: '2027-01-01T00:00:00.000Z' }} counts={counts} now={now} />)
  expect(screen.queryByText(/taking longer than expected/)).not.toBeInTheDocument()

  rerender(<SiteImportProgress job={job} counts={counts} now={now} />)
  expect(screen.getByText(/import a single page to start testing/)).toBeInTheDocument()
})
