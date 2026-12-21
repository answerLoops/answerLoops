// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

/**
 * The Sources tab loads one page at a time, so a type chip asks the server for
 * its file types instead of filtering the rows already loaded.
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

describe('Sources tab: type filter', () => {
  it('asks the server for the chosen type and shows a match that was on a later page', async () => {
    install((q) => {
      if (q.types.length === 0) {
        return json({ sources: [source(90, 'a.md', 'md')], nextCursor: '90', totals: { sources: 200, chunks: 200 } })
      }
      if (q.types.join() === 'notion') return json({ sources: [source(3, 'notion-root', 'notion')], nextCursor: null })
    })
    await renderPage()
    await screen.findByText('a.md')
    await userEvent.click(screen.getByRole('button', { name: 'Notion' }))
    expect(await screen.findByRole('checkbox', { name: 'Select notion-root' })).toBeTruthy()
    expect(screen.queryByText('a.md')).toBeNull()
  })

  it('keeps every chip while more pages exist, even for types not loaded yet', async () => {
    install(() => json({ sources: [source(90, 'a.md', 'md')], nextCursor: '90', totals: { sources: 200, chunks: 200 } }))
    await renderPage()
    await screen.findByText('a.md')
    for (const name of ['All', 'Files', 'URLs', 'GitHub', 'Notion']) {
      expect(screen.getByRole('button', { name })).toBeTruthy()
    }
  })

  it('asks for every member type of a group and keeps them when loading more', async () => {
    const seen: Query[] = []
    install((q) => {
      seen.push(q)
      if (q.types.length === 0) return json({ sources: [source(90, 'a.md', 'md')], nextCursor: '90' })
      if (q.cursor === null) return json({ sources: [source(80, 'acme/docs', 'github')], nextCursor: '80' })
      return json({ sources: [source(70, 'acme/threads', 'github-discussion')], nextCursor: null })
    })
    await renderPage()
    await screen.findByText('a.md')
    await userEvent.click(screen.getByRole('button', { name: 'GitHub' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Load more' }))
    expect(await screen.findByText('acme/threads')).toBeTruthy()
    const more = seen.find((q) => q.cursor === '80')
    expect(more?.types).toEqual(['github', 'github-discussion'])
  })

  it('refetches the totals after a delete under a filter, since a filtered page carries none', async () => {
    let deleted = false
    install((q) => {
      if (q.types.length === 0 && q.limit === '1') return json({ sources: [], nextCursor: null, totals: { sources: 1, chunks: 1 } })
      if (q.types.length === 0) return json({ sources: [source(90, 'a.md', 'md'), source(80, 'b.md', 'md')], nextCursor: '80', totals: { sources: 2, chunks: 2 } })
      return json({ sources: deleted ? [] : [source(3, 'notion-root', 'notion')], nextCursor: null })
    })
    await renderPage()
    await screen.findByText('a.md')
    await userEvent.click(screen.getByRole('button', { name: 'Notion' }))
    await userEvent.click(await screen.findByRole('checkbox', { name: 'Select notion-root' }))
    await userEvent.click(screen.getByRole('button', { name: 'Delete selected' }))
    deleted = true
    await userEvent.click(screen.getByRole('button', { name: 'Confirm' }))
    await waitFor(() => expect(urls.some((u) => u.includes('limit=1') && !u.includes('type='))).toBe(true))
  })
})
