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
}))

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
    CanaryTab: (props: { onCountsChange?: (c: { failing: number }) => void }) => {
      h.onCountsChange.current = props.onCountsChange ?? null
      return <div data-testid="canary-tab" />
    },
  }
})
vi.mock('@/components/dashboard/notion-kb-section', () => ({ NotionKBSection: () => <div /> }))
vi.mock('@/components/dashboard/add-knowledge-section', () => ({ AddKnowledgeSection: () => <div /> }))
vi.mock('@/lib/actions/kb', () => ({ getTicketDraftAction: vi.fn() }))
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
    if (url === '/api/kb' || url === '/api/kb/sources') return json([])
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
