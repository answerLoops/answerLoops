// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

/**
 * The KB page's Sources tab layout: add-content buttons in the header that
 * open dialogs, a row of counts, and one Sources list that also carries the
 * sync control for each connected GitHub repository.
 */

const h = vi.hoisted(() => ({ fetchMock: vi.fn(), runKbSync: vi.fn(), params: { current: new URLSearchParams() } }))

vi.mock('@/lib/actions/kb-auto-sync', () => ({ setAutoSyncIntervalAction: vi.fn(async () => null) }))
vi.mock('next/navigation', () => ({
  useSearchParams: () => h.params.current,
  useRouter: () => ({ replace: vi.fn() }),
}))
vi.mock('@/app/(dashboard)/kb/review-tab', () => ({ ReviewTab: () => <div /> }))
vi.mock('@/app/(dashboard)/kb/coverage-tab', () => ({ CoverageTab: () => <div /> }))
vi.mock('@/components/dashboard/notion-kb-section', () => ({ NotionKBSection: () => <div /> }))
vi.mock('@/components/dashboard/add-knowledge-section', () => ({
  AddKnowledgeSection: () => <div data-testid="add-knowledge-section" />,
}))
vi.mock('@/lib/actions/kb', () => ({ getTicketDraftAction: vi.fn() }))
vi.mock('@/lib/actions/ingest-url', () => ({ ingestUrlAction: vi.fn() }))
vi.mock('@/lib/kb/sync-client', () => ({ runKbSync: h.runKbSync }))

vi.stubGlobal('fetch', h.fetchMock)

const json = (body: unknown) => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) } as Response)

const source = (id: number, filename: string, file_type: string, chunk_count: number) => ({
  id, org_id: 1, filename, file_type, size_bytes: 1024, chunk_count, published: 1, created_at: '', updated_at: '',
})
const repo = {
  id: 5, owner: 'acme', repo: 'docs', kb_enabled: 1, kb_chunk_count: 240, kb_last_synced: '2026-11-24T00:00:00Z',
  kb_synced_commit: null, kb_paths: ['docs'], kb_sync_result: null,
}

function route() {
  h.fetchMock.mockImplementation((url: string) => {
    if (url === '/api/kb/review?limit=0') return json({ counts: { pending: 7 } })
    if (url === '/api/kb/flags?limit=0') return json({ counts: { open: 0 } })
    if (url.startsWith('/api/kb?')) return json({ articles: [], nextCursor: null, counts: { all: 0, needs_review: 0, superseded: 0 } })
    if (url === '/api/kb/sources?limit=50') {
      return json({
        sources: [source(1, 'acme/docs', 'github', 240), source(2, 'https://acme.test/about', 'url', 4)],
        nextCursor: null,
        totals: { sources: 2, chunks: 244 },
      })
    }
    if (url === '/api/kb/sources?limit=50&type=url') {
      return json({ sources: [source(2, 'https://acme.test/about', 'url', 4)], nextCursor: null })
    }
    if (url === '/api/github/repos') return json([repo])
    return json({})
  })
}

async function renderPage() {
  const { default: KBPage } = await import('@/app/(dashboard)/kb/page')
  render(<KBPage />)
  await waitFor(() => expect(screen.getByText('acme/docs')).toBeTruthy())
  await act(async () => {})
}

// Load these once while the file is collected. Cold-loading them can take
// several seconds on a busy machine, and inside the first test that load
// counts against the test's 5s timeout. Later imports in this file reuse the
// packages loaded here.
await import('@/app/(dashboard)/kb/page')

beforeEach(() => {
  cleanup()
  vi.clearAllMocks()
  h.params.current = new URLSearchParams()
  route()
})

describe('KB page: Sources layout', () => {
  it('shows counts for sources, chunks and questions needing review', async () => {
    await renderPage()
    const count = (label: string) =>
      screen.getAllByText(label).find((el) => el.className.includes('text-xs text-slate-500'))?.nextElementSibling?.textContent
    expect(count('Sources')).toBe('2')
    expect(count('Chunks')).toBe('244')
    expect(count('Needs review')).toBe('7')
  })

  it('shows the source and chunk counts when the page opens on another tab', async () => {
    h.params.current = new URLSearchParams('tab=coverage')
    const { default: KBPage } = await import('@/app/(dashboard)/kb/page')
    render(<KBPage />)
    const count = (label: string) =>
      screen.getAllByText(label).find((el) => el.className.includes('text-xs text-slate-500'))?.nextElementSibling?.textContent
    await waitFor(() => expect(count('Sources')).toBe('2'))
    expect(count('Chunks')).toBe('244')
  })

  it('opens each add-content dialog from the header and closes it with Escape', async () => {
    await renderPage()
    expect(screen.queryByRole('dialog')).toBeNull()
    for (const [button, title] of [
      ['+ Write answer', 'Write an answer'],
      ['Upload file', 'Upload file'],
      ['Import URL', 'Import from URL'],
    ] as const) {
      await userEvent.click(screen.getByRole('button', { name: button }))
      expect(screen.getByRole('dialog', { name: title })).toBeTruthy()
      await userEvent.keyboard('{Escape}')
      expect(screen.queryByRole('dialog')).toBeNull()
    }
  })

  it('offers GitHub and Notion under Connect, linking to Integrations', async () => {
    await renderPage()
    expect(screen.getByRole('link', { name: 'GitHub repository' }).getAttribute('href')).toBe('/integrations?tab=github')
    expect(screen.getByRole('link', { name: 'Notion workspace' }).getAttribute('href')).toBe('/integrations?tab=notion')
  })

  it('puts Sync now on the GitHub repository row, not on other sources', async () => {
    await renderPage()
    const rows = screen.getAllByRole('listitem')
    const githubRow = rows.find((r) => within(r).queryByText('acme/docs'))!
    const urlRow = rows.find((r) => within(r).queryByText('https://acme.test/about'))!
    expect(within(githubRow).getByRole('button', { name: 'Sync now' })).toBeTruthy()
    expect(within(urlRow).queryByRole('button', { name: 'Sync now' })).toBeNull()
  })

  it('syncs the repository from its row', async () => {
    h.runKbSync.mockResolvedValue({ ok: true, detail: '3 files updated' })
    await renderPage()
    await userEvent.click(screen.getByRole('button', { name: 'Sync now' }))
    expect(h.runKbSync).toHaveBeenCalledWith(
      '/api/github/sync-kb?repo_id=5',
      '/api/kb/sync-jobs?kind=github_repo&repo_id=5',
      expect.any(Function),
      expect.any(Function),
    )
    expect(await screen.findByText('acme/docs: 3 files updated')).toBeTruthy()
  })

  it('filters the list by type', async () => {
    await renderPage()
    await userEvent.click(screen.getByRole('button', { name: 'URLs' }))
    expect(screen.queryByText('acme/docs')).toBeNull()
    expect(screen.getByText('https://acme.test/about')).toBeTruthy()
  })

  it('shows the totals from the server even when only part of the list is loaded', async () => {
    h.fetchMock.mockImplementation((url: string) => {
      if (url === '/api/kb/sources?limit=50') {
        return json({ sources: [source(9, 'a.md', 'file', 1)], nextCursor: '9', totals: { sources: 120, chunks: 900 } })
      }
      return json({ articles: [], nextCursor: null, counts: { all: 0, needs_review: 0, superseded: 0 } })
    })
    const { default: KBPage } = await import('@/app/(dashboard)/kb/page')
    render(<KBPage />)
    await waitFor(() => expect(screen.getByText('a.md')).toBeTruthy())
    const count = (label: string) =>
      screen.getAllByText(label).find((el) => el.className.includes('text-xs text-slate-500'))?.nextElementSibling?.textContent
    await waitFor(() => expect(count('Sources')).toBe('120'))
    expect(count('Chunks')).toBe('900')
  })

  it('loads the next page of sources with the encoded cursor and hides Load more at the end', async () => {
    h.fetchMock.mockImplementation((url: string) => {
      if (url === '/api/kb/sources?limit=50') {
        return json({ sources: [source(9, 'a.md', 'file', 1)], nextCursor: 'a b', totals: { sources: 2, chunks: 2 } })
      }
      if (url === '/api/kb/sources?limit=50&cursor=a%20b') {
        return json({ sources: [source(3, 'b.md', 'file', 1)], nextCursor: null })
      }
      return json({ articles: [], nextCursor: null, counts: { all: 0, needs_review: 0, superseded: 0 } })
    })
    const { default: KBPage } = await import('@/app/(dashboard)/kb/page')
    render(<KBPage />)
    await userEvent.click(await screen.findByRole('button', { name: 'Load more' }))
    expect(await screen.findByText('b.md')).toBeTruthy()
    expect(screen.getByText('a.md')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull()
  })

  it('shows an alert and keeps Load more when the next page fails', async () => {
    h.fetchMock.mockImplementation((url: string) => {
      if (url === '/api/kb/sources?limit=50') return json({ sources: [source(9, 'a.md', 'file', 1)], nextCursor: '9' })
      if (url.startsWith('/api/kb/sources?limit=50&cursor=')) return Promise.reject(new Error('offline'))
      return json({ articles: [], nextCursor: null, counts: { all: 0, needs_review: 0, superseded: 0 } })
    })
    const { default: KBPage } = await import('@/app/(dashboard)/kb/page')
    render(<KBPage />)
    await userEvent.click(await screen.findByRole('button', { name: 'Load more' }))
    expect((await screen.findByRole('alert')).textContent).toContain('Could not load more sources.')
    expect(screen.getByRole('button', { name: 'Load more' })).toBeTruthy()
    expect(screen.getByText('a.md')).toBeTruthy()
  })

  it('keeps keyboard focus on Load more after the next page is appended', async () => {
    h.fetchMock.mockImplementation((url: string) => {
      if (url === '/api/kb/sources?limit=50') return json({ sources: [source(9, 'a.md', 'file', 1)], nextCursor: '9' })
      if (url === '/api/kb/sources?limit=50&cursor=9') {
        // Browsers drop focus from a button that is disabled while it loads.
        ;(document.activeElement as HTMLElement | null)?.blur()
        return json({ sources: [source(3, 'b.md', 'file', 1)], nextCursor: '3' })
      }
      return json({ articles: [], nextCursor: null, counts: { all: 0, needs_review: 0, superseded: 0 } })
    })
    const { default: KBPage } = await import('@/app/(dashboard)/kb/page')
    render(<KBPage />)
    const button = await screen.findByRole('button', { name: 'Load more' })
    button.focus()
    await userEvent.keyboard('{Enter}')
    expect(await screen.findByText('b.md')).toBeTruthy()
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Load more' })))
  })

  it('shows no sources list when the response has no sources array', async () => {
    h.fetchMock.mockImplementation((url: string) => {
      if (url.startsWith('/api/kb/sources')) return json({ error: 'unexpected' })
      return json({ articles: [], nextCursor: null, counts: { all: 0, needs_review: 0, superseded: 0 } })
    })
    const { default: KBPage } = await import('@/app/(dashboard)/kb/page')
    render(<KBPage />)
    await act(async () => {})
    expect(screen.queryByRole('checkbox', { name: 'Select all sources' })).toBeNull()
  })

  it('shows the load-more error when the next page has no sources array', async () => {
    h.fetchMock.mockImplementation((url: string) => {
      if (url === '/api/kb/sources?limit=50') return json({ sources: [source(9, 'a.md', 'file', 1)], nextCursor: '9' })
      if (url.startsWith('/api/kb/sources?limit=50&cursor=')) return json({ error: 'unexpected' })
      return json({ articles: [], nextCursor: null, counts: { all: 0, needs_review: 0, superseded: 0 } })
    })
    const { default: KBPage } = await import('@/app/(dashboard)/kb/page')
    render(<KBPage />)
    await userEvent.click(await screen.findByRole('button', { name: 'Load more' }))
    expect((await screen.findByRole('alert')).textContent).toContain('Could not load more sources.')
  })

  describe('after a partly failed bulk delete', () => {
    // 501 selected sources go out as two requests; the second one fails, so one id fails.
    const all = Array.from({ length: 501 }, (_, i) => source(i + 1, `file-${i + 1}.md`, 'file', 1))

    async function deleteAll(reloadedPage: ReturnType<typeof source>[]) {
      let deleted = false
      let bulkCalls = 0
      h.fetchMock.mockImplementation((url: string) => {
        if (url === '/api/kb/bulk-delete') {
          bulkCalls += 1
          deleted = true
          const ok = bulkCalls === 1
          return Promise.resolve({ ok, status: ok ? 200 : 500, json: () => Promise.resolve({}) } as Response)
        }
        if (url === '/api/kb/sources?limit=50') {
          const sources = deleted ? reloadedPage : all
          return json({ sources, nextCursor: null, totals: { sources: sources.length, chunks: sources.length } })
        }
        return json({ articles: [], nextCursor: null, counts: { all: 0, needs_review: 0, superseded: 0 } })
      })
      const { default: KBPage } = await import('@/app/(dashboard)/kb/page')
      render(<KBPage />)
      await screen.findByText('file-501.md', {}, { timeout: 5000 })
      // fireEvent keeps this fast with 501 rows on screen.
      fireEvent.click(screen.getByRole('checkbox', { name: 'Select all sources' }))
      fireEvent.click(screen.getByRole('button', { name: 'Delete selected' }))
      fireEvent.click(screen.getByRole('button', { name: 'Confirm' }))
      return screen.findByRole('alert', {}, { timeout: 5000 })
    }

    it('does not count a failed source that is missing from the reloaded first page', async () => {
      const alert = await deleteAll([source(1, 'file-1.md', 'file', 1)])
      expect(alert.textContent).toContain('Deleted 500 of 501 sources.')
      expect(screen.queryByText(/selected\)/)).toBeNull()
      expect(screen.queryByRole('button', { name: 'Delete selected' })).toBeNull()
    }, 20000)

    it('keeps a failed source selected when the reloaded first page still lists it', async () => {
      await deleteAll([source(1, 'file-1.md', 'file', 1), source(501, 'file-501.md', 'file', 1)])
      expect(screen.getByText('(1 selected)')).toBeTruthy()
    }, 20000)
  })
})
