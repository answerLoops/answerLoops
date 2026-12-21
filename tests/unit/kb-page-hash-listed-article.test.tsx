// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen } from '@testing-library/react'

/**
 * Following a link that only changes the hash: an article that is already on
 * the page is not fetched again.
 */

const h = vi.hoisted(() => ({ fetchMock: vi.fn() }))

vi.mock('@/lib/actions/kb-auto-sync', () => ({ setAutoSyncIntervalAction: vi.fn(async () => null) }))
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ replace: vi.fn() }),
}))
vi.mock('@/app/(dashboard)/kb/review-tab', () => ({ ReviewTab: () => <div /> }))
vi.mock('@/app/(dashboard)/kb/coverage-tab', () => ({ CoverageTab: () => <div /> }))
vi.mock('@/components/dashboard/notion-kb-section', () => ({ NotionKBSection: () => <div /> }))
vi.mock('@/components/dashboard/add-knowledge-section', () => ({ AddKnowledgeSection: () => <div /> }))
vi.mock('@/lib/actions/kb', () => ({ getTicketDraftAction: vi.fn(), verifyArticleAction: vi.fn() }))
vi.mock('@/lib/actions/ingest-url', () => ({ ingestUrlAction: vi.fn() }))
vi.mock('@/lib/kb/sync-client', () => ({ runKbSync: vi.fn() }))

vi.stubGlobal('fetch', h.fetchMock)

const json = (body: unknown) => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) } as Response)

const article = (id: number) => ({
  id,
  question: `Question ${id}`,
  answer: `Answer ${id}`,
  source_ticket_id: null,
  source_ticket_number: null,
  source_id: null,
  source_page: null,
  published: 1,
  created_at: '2026-10-01T00:00:00.000Z',
  updated_at: '2026-10-01T00:00:00.000Z',
})

await import('@/app/(dashboard)/kb/page')

beforeEach(() => {
  cleanup()
  vi.clearAllMocks()
})
afterEach(() => {
  window.location.hash = ''
})

describe('hash link to an article already on the page', () => {
  it('does not fetch the article when only the hash changes to one that is listed', async () => {
    Element.prototype.scrollIntoView = vi.fn()
    h.fetchMock.mockImplementation((url: string) => {
      if (url.startsWith('/api/kb?')) {
        return json({ articles: [1, 2, 3, 4, 5].map(article), nextCursor: null, counts: { all: 5, needs_review: 0, superseded: 0 } })
      }
      if (url.startsWith('/api/kb/sources')) return json({ sources: [], nextCursor: null, totals: { sources: 0, chunks: 0 } })
      if (url === '/api/github/repos') return json([])
      return json({ counts: {} })
    })
    const { default: KBPage } = await import('@/app/(dashboard)/kb/page')
    render(<KBPage />)
    await screen.findByText('Question 3')
    await act(async () => {
      window.location.hash = '#article-3'
      window.dispatchEvent(new HashChangeEvent('hashchange'))
    })
    expect(h.fetchMock.mock.calls.some(([u]) => String(u).includes('article='))).toBe(false)
    expect(screen.getAllByText('Question 3')).toHaveLength(1)
  })
})
