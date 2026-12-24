// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

/**
 * The KB page's Canary questions tab: its failing-count badge, tab selection
 * from the URL, and the URL written on a click. The tab body is stubbed (its
 * own behavior is covered in kb-canary-tab.test.tsx); isFailing stays real so
 * the badge counts the same way the tab does.
 */

const h = vi.hoisted(() => ({
  fetchMock: vi.fn(),
  replace: vi.fn(),
  params: { current: new URLSearchParams() },
  onCountsChange: { current: null as null | ((c: { failing: number }) => void) },
  pinProps: { current: null as null | { pinArticleId?: number | null; onPinHandled?: () => void } },
  articles: { current: [] as unknown[] },
}))

vi.mock('@/lib/actions/kb-auto-sync', () => ({ setAutoSyncIntervalAction: vi.fn(async () => null) }))
vi.mock('next/navigation', () => ({
  useSearchParams: () => h.params.current,
  useRouter: () => ({ replace: h.replace }),
}))
vi.mock('@/app/(dashboard)/kb/review-tab', () => ({ ReviewTab: () => <div data-testid="review-tab" /> }))
vi.mock('@/app/(dashboard)/kb/coverage-tab', () => ({ CoverageTab: () => <div data-testid="coverage-tab" /> }))
vi.mock('@/app/(dashboard)/kb/flags-tab', () => ({ FlagsTab: () => <div data-testid="flags-tab" /> }))
vi.mock('@/app/(dashboard)/kb/gaps-tab', () => ({ GapsTab: () => <div data-testid="gaps-tab" /> }))
vi.mock('@/app/(dashboard)/kb/canary-tab', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/app/(dashboard)/kb/canary-tab')>()
  return {
    ...actual,
    CanaryTab: (props: {
      onCountsChange?: (c: { failing: number }) => void
      pinArticleId?: number | null
      onPinHandled?: () => void
    }) => {
      h.onCountsChange.current = props.onCountsChange ?? null
      h.pinProps.current = { pinArticleId: props.pinArticleId, onPinHandled: props.onPinHandled }
      return <div data-testid="canary-tab" />
    },
  }
})
vi.mock('@/components/dashboard/notion-kb-section', () => ({ NotionKBSection: () => <div /> }))
vi.mock('@/components/dashboard/add-knowledge-section', () => ({ AddKnowledgeSection: () => <div /> }))
vi.mock('@/lib/actions/kb', () => ({ getTicketDraftAction: vi.fn(), verifyArticleAction: vi.fn() }))
vi.mock('@/lib/actions/ingest-url', () => ({ ingestUrlAction: vi.fn() }))
vi.mock('@/lib/kb/sync-client', () => ({ runKbSync: vi.fn() }))

vi.stubGlobal('fetch', h.fetchMock)

const json = (body: unknown, ok = true, status = ok ? 200 : 403) =>
  Promise.resolve({ ok, status, json: () => Promise.resolve(body) } as Response)

const result = (outcome: 'pass' | 'fail' | 'error', editedSince = false) => ({
  runId: 1,
  outcome,
  missing: [],
  stale: [],
  articleIds: [],
  checkedAt: '2026-11-20T10:00:00.000Z',
  editedSince,
})
const canary = (id: number, lastResult: ReturnType<typeof result> | null) => ({
  id,
  question: `Q${id}`,
  mustInclude: ['x'],
  mustNotInclude: [],
  note: null,
  lastResult,
})

function route(canaries: () => Promise<Response>) {
  h.fetchMock.mockImplementation((url: string) => {
    if (url === '/api/kb/canaries') return canaries()
    if (url === '/api/kb/flags?limit=0') return json({ counts: { open: 0, resolved: 0, dismissed: 0 } })
    if (url === '/api/kb/review?limit=0') return json({ counts: { pending: 0 } })
    if (url.startsWith('/api/kb?')) return json({ articles: h.articles.current, nextCursor: null, counts: { all: h.articles.current.length, needs_review: 0, superseded: 0 } })
    if (url.startsWith('/api/kb/sources')) return json({ sources: [], nextCursor: null, totals: { sources: 0, chunks: 0 } })
    return json({})
  })
}

async function renderPage(search = '') {
  h.params.current = new URLSearchParams(search)
  const { default: KBPage } = await import('@/app/(dashboard)/kb/page')
  const view = render(<KBPage />)
  await waitFor(() => expect(h.fetchMock).toHaveBeenCalledWith('/api/kb/canaries'))
  await act(async () => {})
  return view
}

const tab = (name: RegExp | string) => screen.getByRole('tab', { name })

beforeEach(() => {
  cleanup()
  vi.clearAllMocks()
  h.onCountsChange.current = null
  h.pinProps.current = null
  h.articles.current = []
  window.history.replaceState({}, '', '/kb')
  route(() => json({ canaries: [] }))
})

describe('KB page: Canary questions tab', () => {
  it('has the tab, and shows its body for ?tab=canaries', async () => {
    await renderPage('tab=canaries')
    expect(tab('Canary questions').getAttribute('aria-selected')).toBe('true')
    expect(screen.getByTestId('canary-tab')).toBeTruthy()
    expect(screen.queryByTestId('review-tab')).toBeNull()
  })

  it('does not show it by default', async () => {
    await renderPage('')
    expect(tab('Sources').getAttribute('aria-selected')).toBe('true')
    expect(screen.queryByTestId('canary-tab')).toBeNull()
  })

  it('writes ?tab=canaries to the URL when the tab is clicked', async () => {
    await renderPage('')
    await userEvent.setup().click(tab('Canary questions'))
    expect(h.replace).toHaveBeenCalledWith('/kb?tab=canaries', { scroll: false })
  })

  it('badges the count of failing questions, not passing or edited-since ones', async () => {
    route(() =>
      json({
        canaries: [
          canary(1, result('fail')),
          canary(2, result('error')),
          canary(3, result('pass')),
          canary(4, result('fail', true)),
          canary(5, null),
        ],
      })
    )
    await renderPage('')
    await waitFor(() => expect(tab(/^Canary questions\s*2$/)).toBeTruthy())
  })

  it('shows no badge when nothing is failing', async () => {
    route(() => json({ canaries: [canary(1, result('pass'))] }))
    await renderPage('')
    expect(tab('Canary questions')).toBeTruthy()
  })

  it('keeps no badge when the count request is refused or fails', async () => {
    route(() => json({ error: 'nope' }, false))
    await renderPage('')
    expect(tab('Canary questions')).toBeTruthy()
    cleanup()
    route(() => Promise.reject(new TypeError('Failed to fetch')))
    await renderPage('')
    expect(tab('Canary questions')).toBeTruthy()
  })

  it('updates the badge when the tab reports new counts', async () => {
    await renderPage('tab=canaries')
    act(() => h.onCountsChange.current?.({ failing: 3 }))
    await waitFor(() => expect(tab(/^Canary questions\s*3$/)).toBeTruthy())
    act(() => h.onCountsChange.current?.({ failing: 0 }))
    await waitFor(() => expect(tab('Canary questions')).toBeTruthy())
  })
})

const article = (id: number, question: string, over: Record<string, unknown> = {}) => ({
  id,
  question,
  answer: `Answer to ${question}`,
  source_ticket_id: null,
  source_ticket_number: null,
  source_id: null,
  source_page: null,
  published: 1,
  created_at: '2026-10-01T00:00:00.000Z',
  updated_at: '2026-10-01T00:00:00.000Z',
  ...over,
})

describe('KB page: pinning an article as a canary', () => {
  it('passes a numeric ?pin= to the Canary questions tab', async () => {
    await renderPage('tab=canaries&pin=42')
    expect(h.pinProps.current?.pinArticleId).toBe(42)
    expect(typeof h.pinProps.current?.onPinHandled).toBe('function')
  })

  it('passes no pin without ?pin=', async () => {
    await renderPage('tab=canaries')
    expect(h.pinProps.current?.pinArticleId).toBeNull()
  })

  it.each(['abc', '0', '-3', '1.5', '01', '4e2', ' 7', '12345678901', ''])('ignores ?pin=%j', async (pin) => {
    await renderPage(`tab=canaries&pin=${encodeURIComponent(pin)}`)
    expect(h.pinProps.current?.pinArticleId).toBeNull()
  })

  it('drops pin from the address once the tab has used it, keeping the tab', async () => {
    window.history.replaceState({}, '', '/kb?tab=canaries&pin=42')
    await renderPage('tab=canaries&pin=42')
    act(() => h.pinProps.current?.onPinHandled?.())
    expect(h.replace).toHaveBeenCalledWith('/kb?tab=canaries', { scroll: false })
  })

  it('goes back to plain /kb when pin was the only parameter', async () => {
    window.history.replaceState({}, '', '/kb?pin=42')
    await renderPage('tab=canaries&pin=42')
    act(() => h.pinProps.current?.onPinHandled?.())
    expect(h.replace).toHaveBeenCalledWith('/kb', { scroll: false })
  })

  it('leaves the address alone when pin is already gone', async () => {
    window.history.replaceState({}, '', '/kb?tab=canaries')
    await renderPage('tab=canaries&pin=42')
    act(() => h.pinProps.current?.onPinHandled?.())
    expect(h.replace).not.toHaveBeenCalled()
  })

  it('offers "Pin as canary" on each article to someone who can manage canaries', async () => {
    h.articles.current = [article(11, 'How do refunds work?'), article(12, 'Where is my invoice?', { source_ticket_number: 88 })]
    route(() => json({ canaries: [], canManage: true }))
    await renderPage('')
    await screen.findByRole('heading', { name: 'How do refunds work?' })
    const links = await screen.findAllByRole('link', { name: 'Pin as canary' })
    expect(links.map((l) => l.getAttribute('href'))).toEqual(['/kb?tab=canaries&pin=11', '/kb?tab=canaries&pin=12'])
    // The ticket link stays alongside it.
    expect(screen.getByRole('link', { name: /From ticket #88/ }).getAttribute('href')).toBe('/tickets/88')
  })

  it('offers no pin link to a member', async () => {
    h.articles.current = [article(11, 'How do refunds work?')]
    route(() => json({ canaries: [], canManage: false }))
    await renderPage('')
    await screen.findByRole('heading', { name: 'How do refunds work?' })
    expect(screen.queryByRole('link', { name: 'Pin as canary' })).toBeNull()
  })

  it('offers no pin link when the canary request is refused or fails', async () => {
    h.articles.current = [article(11, 'How do refunds work?')]
    route(() => json({ error: 'nope' }, false))
    await renderPage('')
    await screen.findByRole('heading', { name: 'How do refunds work?' })
    expect(screen.queryByRole('link', { name: 'Pin as canary' })).toBeNull()
    cleanup()
    route(() => Promise.reject(new TypeError('Failed to fetch')))
    await renderPage('')
    await screen.findByRole('heading', { name: 'How do refunds work?' })
    expect(screen.queryByRole('link', { name: 'Pin as canary' })).toBeNull()
  })

  it('treats a canManage that is not exactly true as a member', async () => {
    h.articles.current = [article(11, 'How do refunds work?')]
    route(() => json({ canaries: [], canManage: 'yes' }))
    await renderPage('')
    await screen.findByRole('heading', { name: 'How do refunds work?' })
    expect(screen.queryByRole('link', { name: 'Pin as canary' })).toBeNull()
  })
})
