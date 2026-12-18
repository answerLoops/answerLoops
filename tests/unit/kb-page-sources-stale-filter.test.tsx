// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

/**
 * The Sources tab type filter: an empty result for a chip says so, and a slow
 * answer for an earlier chip cannot replace the list of a newer one.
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
vi.mock('@/lib/actions/kb', () => ({ getTicketDraftAction: vi.fn() }))
vi.mock('@/lib/actions/ingest-url', () => ({ ingestUrlAction: vi.fn() }))
vi.mock('@/lib/kb/sync-client', () => ({ runKbSync: vi.fn() }))

vi.stubGlobal('fetch', h.fetchMock)

const json = (body: unknown) => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) } as Response)
const source = (id: number, filename: string, file_type: string) => ({
  id, org_id: 1, filename, file_type, size_bytes: 1, chunk_count: 1, published: 1, created_at: '', updated_at: '',
})

type Query = { types: string[]; cursor: string | null; limit: string | null }
type Handler = (query: Query, init?: RequestInit) => Promise<Response> | undefined
const urls: string[] = []

function install(sourcesHandler: Handler) {
  h.fetchMock.mockImplementation((url: string, init?: RequestInit) => {
    urls.push(url)
    if (url.startsWith('/api/kb/sources')) {
      const params = new URL(url, 'http://x.test').searchParams
      const query = { types: params.getAll('type').flatMap((t) => t.split(',')), cursor: params.get('cursor'), limit: params.get('limit') }
      return sourcesHandler(query, init) ?? json({ sources: [], nextCursor: null })
    }
    if (url === '/api/kb/bulk-delete') return json({ deleted: 1 })
    if (url === '/api/github/repos') return json([])
    if (url.startsWith('/api/kb?')) return json({ articles: [], nextCursor: null, counts: { all: 0, needs_review: 0, superseded: 0 } })
    return json({ counts: {} })
  })
}

async function renderPage() {
  const { default: KBPage } = await import('@/app/(dashboard)/kb/page')
  render(<KBPage />)
}

await import('@/app/(dashboard)/kb/page')

beforeEach(() => {
  cleanup()
  vi.clearAllMocks()
  urls.length = 0
})

describe('Sources tab: type filter, empty and stale answers', () => {
  it('keeps All selected when the user returns to it while another filter is loading', async () => {
    let releaseNotion!: (response: Response) => void
    install((query) => {
      if (query.types.length === 0) {
        return json({ sources: [source(90, 'a.md', 'md')], nextCursor: '90' })
      }
      return new Promise<Response>((resolve) => { releaseNotion = resolve })
    })
    await renderPage()
    await screen.findByText('a.md')
    await userEvent.click(screen.getByRole('button', { name: 'Notion' }))
    await userEvent.click(screen.getByRole('button', { name: 'All', exact: true }))
    await act(async () => {
      releaseNotion(await json({ sources: [source(3, 'notion-root', 'notion')], nextCursor: null }))
    })
    expect(screen.getByRole('button', { name: 'All', exact: true }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByText('a.md')).toBeTruthy()
    expect(screen.queryByText('notion-root')).toBeNull()
  })

  it('says there are no sources of the type when the server returns none for the chip', async () => {
    install((q) => {
      if (q.types.length === 0) return json({ sources: [source(90, 'a.md', 'md')], nextCursor: '90', totals: { sources: 3, chunks: 3 } })
      return json({ sources: [], nextCursor: null })
    })
    await renderPage()
    await screen.findByText('a.md')
    expect(screen.queryByText('No sources of this type.')).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Notion' }))
    expect(await screen.findByText('No sources of this type.')).toBeTruthy()
    expect(screen.queryByText('a.md')).toBeNull()
  })

  it('ignores a slow answer for an earlier chip that arrives after a newer chip loaded', async () => {
    let releaseNotion!: (r: Response) => void
    install((q) => {
      if (q.types.length === 0) return json({ sources: [source(90, 'a.md', 'md')], nextCursor: '90', totals: { sources: 3, chunks: 3 } })
      if (q.types.join() === 'notion') return new Promise<Response>((r) => { releaseNotion = r })
      if (q.types.includes('github')) return json({ sources: [source(80, 'acme/docs', 'github')], nextCursor: null })
    })
    await renderPage()
    await screen.findByText('a.md')
    await userEvent.click(screen.getByRole('button', { name: 'Notion' }))
    await userEvent.click(screen.getByRole('button', { name: 'GitHub' }))
    expect(await screen.findByText('acme/docs')).toBeTruthy()
    await act(async () => {
      releaseNotion(await json({ sources: [source(3, 'notion-root', 'notion')], nextCursor: null }))
    })
    expect(screen.queryByText('notion-root')).toBeNull()
    expect(screen.getByText('acme/docs')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'GitHub' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole('button', { name: 'Notion' }).getAttribute('aria-pressed')).toBe('false')
  })
})
