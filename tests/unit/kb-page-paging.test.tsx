// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

/**
 * The KB page's bulk delete: selected articles are removed with one request
 * (split into requests of at most 500), and failures keep the selection.
 */

const h = vi.hoisted(() => ({
  fetchMock: vi.fn(),
  articles: { current: [] as unknown[] },
  bulk: { current: (() => ({ ok: true, status: 200 })) as (body: { kind: string; ids: number[] }) => { ok: boolean; status: number } },
}))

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

const bulkCalls = () =>
  h.fetchMock.mock.calls.filter(([url]) => url === '/api/kb/bulk-delete') as [string, { method: string; body: string }][]
const articleLoads = () => h.fetchMock.mock.calls.filter(([url]) => String(url).startsWith('/api/kb?')).length

async function renderPage(count: number) {
  h.articles.current = Array.from({ length: count }, (_, i) => article(i + 1))
  const { default: KBPage } = await import('@/app/(dashboard)/kb/page')
  render(<KBPage />)
  await waitFor(() => expect(screen.getByText('Question 1')).toBeTruthy())
  await act(async () => {})
}

// Load the page and its packages while the file is collected so the first test
// does not spend its timeout on a cold import.
await import('@/app/(dashboard)/kb/page')

beforeEach(() => {
  cleanup()
  vi.clearAllMocks()
  h.bulk.current = () => ({ ok: true, status: 200 })
  h.fetchMock.mockImplementation((url: string, init?: { body?: string }) => {
    if (url === '/api/kb/bulk-delete') {
      const res = h.bulk.current(JSON.parse(init?.body ?? '{}'))
      return Promise.resolve({ ...res, json: () => Promise.resolve({}) } as Response)
    }
    if (url.startsWith('/api/kb?')) return json({ articles: h.articles.current, nextCursor: null, counts: { all: (h.articles.current as unknown[]).length, needs_review: 0, superseded: 0 } })
    if (url === '/api/kb/review?limit=0') return json({ counts: { pending: 0 } })
    if (url === '/api/kb/flags?limit=0') return json({ counts: { open: 0 } })
    if (url.startsWith('/api/kb/sources')) return json({ sources: [], nextCursor: null, totals: { sources: 0, chunks: 0 } })
    if (url === '/api/github/repos') return json([])
    return json({})
  })
})

async function deleteAllSelected(count: number) {
  const user = userEvent.setup()
  // The articles list's "select all" sits just before its per-article boxes.
  const boxes = screen.getAllByRole('checkbox')
  await user.click(boxes[boxes.length - count - 1])
  await user.click(screen.getByRole('button', { name: 'Delete selected' }))
  await user.click(screen.getByRole('button', { name: 'Confirm' }))
}

describe('bulk delete', () => {
  it('sends one request for the selected articles, then clears the selection and reloads', async () => {
    await renderPage(3)
    const loadsBefore = articleLoads()
    await deleteAllSelected(3)
    await waitFor(() => expect(articleLoads()).toBeGreaterThan(loadsBefore))
    const calls = bulkCalls()
    expect(calls).toHaveLength(1)
    expect(calls[0][1].method).toBe('POST')
    expect(JSON.parse(calls[0][1].body)).toEqual({ kind: 'article', ids: [1, 2, 3] })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Delete selected' })).toBeNull()
  })

  it('shows the permission message when the server refuses', async () => {
    h.bulk.current = () => ({ ok: false, status: 403 })
    await renderPage(3)
    await deleteAllSelected(3)
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe('Only workspace owners and admins can delete knowledge base content.')
    expect(screen.getByRole('button', { name: 'Delete selected' })).toBeTruthy()
  })

  it('keeps the selection and shows the error text on other failures', async () => {
    h.bulk.current = () => ({ ok: false, status: 500 })
    await renderPage(3)
    await deleteAllSelected(3)
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe('Could not delete 3 articles. Try again.')
    expect(screen.getByText('3 of 3 selected')).toBeTruthy()
  })

  it('splits a selection of 501 into requests of 500 and 1', async () => {
    await renderPage(501)
    await deleteAllSelected(501)
    await waitFor(() => expect(bulkCalls()).toHaveLength(2))
    const [first, second] = bulkCalls().map(([, init]) => JSON.parse(init.body) as { kind: string; ids: number[] })
    expect(first.ids).toHaveLength(500)
    expect(second.ids).toEqual([501])
    expect(first.kind).toBe('article')
    expect(second.kind).toBe('article')
  })

  it('reloads and keeps the unsent ids selected when a later request fails', async () => {
    let n = 0
    h.bulk.current = () => (++n === 1 ? { ok: true, status: 200 } : { ok: false, status: 500 })
    await renderPage(501)
    const loadsBefore = articleLoads()
    await deleteAllSelected(501)
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe('Deleted 500 of 501 articles. Could not delete one article. Try again.')
    expect(articleLoads()).toBeGreaterThan(loadsBefore)
    expect(bulkCalls()).toHaveLength(2)
  })

  it('does not keep an article selected when it is not in the reloaded first page', async () => {
    let n = 0
    h.bulk.current = () => (++n === 1 ? { ok: true, status: 200 } : { ok: false, status: 500 })
    await renderPage(501)
    // After the first request succeeds the list reloads with only a few articles.
    h.articles.current = [article(1), article(2)]
    await deleteAllSelected(501)
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe('Deleted 500 of 501 articles. Could not delete one article. Try again.')
    await waitFor(() => expect(screen.queryByText('Question 501')).toBeNull())
    expect(screen.queryByText(/ selected$/)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Delete selected' })).toBeNull()
  })
})

describe('bulk delete when the request cannot be sent', () => {
  it('keeps the selection and shows the error text', async () => {
    await renderPage(3)
    const base = h.fetchMock.getMockImplementation()!
    h.fetchMock.mockImplementation((url: string, init?: { body?: string }) =>
      url === '/api/kb/bulk-delete' ? Promise.reject(new Error('offline')) : base(url, init)
    )
    await deleteAllSelected(3)
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe('Could not delete 3 articles. Try again.')
    expect(screen.getByText('3 of 3 selected')).toBeTruthy()
  })
})

describe('article list paging', () => {
  const counts = { all: 120, needs_review: 7, superseded: 3 }
  const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => article(from + i))
  const listUrls = () => h.fetchMock.mock.calls.map(([url]) => String(url)).filter((url) => url.startsWith('/api/kb?'))
  const questions = () => Array.from(document.querySelectorAll('ul > li h2')).map((el) => el.textContent)

  type Page = { articles: unknown[]; nextCursor: string | null; counts?: unknown }
  function serve(handler: (url: string) => Promise<Response> | Response) {
    const base = h.fetchMock.getMockImplementation()!
    h.fetchMock.mockImplementation((url: string, init?: { body?: string }) =>
      url.startsWith('/api/kb?') ? handler(url) : base(url, init)
    )
  }
  const page = (body: Page) => json(body)

  async function mountPage() {
    const { default: KBPage } = await import('@/app/(dashboard)/kb/page')
    render(<KBPage />)
    await waitFor(() => expect(screen.getByText('Question 1')).toBeTruthy())
    await act(async () => {})
  }

  it('asks for 50 articles in the default order and shows Load more while a cursor is returned', async () => {
    serve(() => page({ articles: range(1, 50), nextCursor: 'a+b/c=', counts }))
    await mountPage()
    expect(listUrls()).toEqual(['/api/kb?limit=50&sort=newest&review=all'])
    expect(screen.getByText('Question 50')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Load more' })).toBeTruthy()
  })

  it('appends the next page with the encoded cursor and hides Load more when there is none left', async () => {
    const user = userEvent.setup()
    serve((url) =>
      url.includes('cursor=')
        ? page({ articles: range(51, 60), nextCursor: null })
        : page({ articles: range(1, 50), nextCursor: 'a+b/c=', counts })
    )
    await mountPage()
    await user.click(screen.getByRole('button', { name: 'Load more' }))
    await screen.findByText('Question 60')
    expect(listUrls()[1]).toBe('/api/kb?limit=50&sort=newest&review=all&cursor=a%2Bb%2Fc%3D')
    expect(questions()).toHaveLength(60)
    expect(screen.getByText('Question 1')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull()
  })

  it('disables the button and shows loading while a page is fetched', async () => {
    const user = userEvent.setup()
    let release: (r: Response) => void = () => {}
    serve((url) =>
      url.includes('cursor=')
        ? new Promise<Response>((r) => { release = r })
        : page({ articles: range(1, 50), nextCursor: 'next', counts })
    )
    await mountPage()
    await user.click(screen.getByRole('button', { name: 'Load more' }))
    const busy = screen.getByRole('button', { name: 'Loading…' }) as HTMLButtonElement
    expect(busy.disabled).toBe(true)
    await act(async () => {
      release(await page({ articles: range(51, 51), nextCursor: null }))
    })
    await screen.findByText('Question 51')
  })

  it('keeps the loaded articles and offers a retry when a page fails to load', async () => {
    const user = userEvent.setup()
    let fail = true
    serve((url) => {
      if (!url.includes('cursor=')) return page({ articles: range(1, 50), nextCursor: 'next', counts })
      if (fail) return Promise.resolve({ ok: false, status: 500, json: () => Promise.resolve({ error: 'x' }) } as Response)
      return page({ articles: range(51, 52), nextCursor: null })
    })
    await mountPage()
    await user.click(screen.getByRole('button', { name: 'Load more' }))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('Could not load more articles.')
    expect(questions()).toHaveLength(50)
    fail = false
    await user.click(screen.getByRole('button', { name: 'Load more' }))
    await screen.findByText('Question 52')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('refetches from the first page when the review filter, sort or resolutions setting changes', async () => {
    const user = userEvent.setup()
    serve((url) =>
      url.includes('cursor=')
        ? page({ articles: range(51, 60), nextCursor: null })
        : page({ articles: range(1, 50), nextCursor: 'next', counts })
    )
    await mountPage()
    await user.click(screen.getByRole('button', { name: 'Load more' }))
    await screen.findByText('Question 60')

    await user.selectOptions(screen.getByRole('combobox', { name: /show/i }), 'needs_review')
    await waitFor(() => expect(listUrls().at(-1)).toBe('/api/kb?limit=50&sort=newest&review=needs_review'))
    await waitFor(() => expect(questions()).toHaveLength(50))

    await user.selectOptions(screen.getByRole('combobox', { name: /sort/i }), 'oldest')
    await waitFor(() => expect(listUrls().at(-1)).toBe('/api/kb?limit=50&sort=oldest&review=needs_review'))

    await user.click(screen.getByRole('checkbox', { name: /saved resolutions only/i }))
    await waitFor(() =>
      expect(listUrls().at(-1)).toBe('/api/kb?limit=50&sort=oldest&review=needs_review&resolutions=1')
    )
  })

  it('takes the review counts and article total from the response, and later pages do not change them', async () => {
    const user = userEvent.setup()
    serve((url) =>
      url.includes('cursor=')
        ? page({ articles: range(51, 60), nextCursor: null })
        : page({ articles: range(1, 50), nextCursor: 'next', counts })
    )
    await mountPage()
    const options = () => Array.from(screen.getByRole('combobox', { name: /show/i }).querySelectorAll('option')).map((o) => o.textContent)
    expect(options()).toEqual(['All articles', 'Needs review (7)', 'Superseded (3)'])
    expect(screen.getByText('50 of 120 articles')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Load more' }))
    await screen.findByText('Question 60')
    expect(options()).toEqual(['All articles', 'Needs review (7)', 'Superseded (3)'])
    expect(screen.getByText('60 of 120 articles')).toBeTruthy()
  })

  it('ignores a page that arrives after the filter changed', async () => {
    const user = userEvent.setup()
    let releaseMore: (r: Response) => void = () => {}
    serve((url) => {
      if (url.includes('cursor=')) return new Promise<Response>((r) => { releaseMore = r })
      if (url.includes('review=needs_review')) return page({ articles: [article(900)], nextCursor: null, counts })
      return page({ articles: range(1, 50), nextCursor: 'next', counts })
    })
    await mountPage()
    await user.click(screen.getByRole('button', { name: 'Load more' }))
    await user.selectOptions(screen.getByRole('combobox', { name: /show/i }), 'needs_review')
    await screen.findByText('Question 900')
    await act(async () => {
      releaseMore(await page({ articles: range(51, 60), nextCursor: 'later' }))
    })
    expect(questions()).toEqual(['Question 900'])
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull()
  })

  it('ignores a first page that arrives after a newer filter change', async () => {
    const user = userEvent.setup()
    const pending: Record<string, (r: Response) => void> = {}
    serve((url) => {
      if (url.includes('review=needs_review') || url.includes('review=superseded')) {
        return new Promise<Response>((r) => { pending[url.includes('superseded') ? 'superseded' : 'needs'] = r })
      }
      return page({ articles: range(1, 3), nextCursor: null, counts })
    })
    await mountPage()
    const show = screen.getByRole('combobox', { name: /show/i })
    await user.selectOptions(show, 'needs_review')
    await user.selectOptions(show, 'superseded')
    await act(async () => {
      pending.superseded(await page({ articles: [article(700)], nextCursor: null }))
    })
    await act(async () => {
      pending.needs(await page({ articles: [article(800)], nextCursor: null }))
    })
    expect(questions()).toEqual(['Question 700'])
  })

  describe('links to an article that is not on the first page', () => {
    afterEach(() => {
      window.location.hash = ''
    })
    const withScroll = () => {
      const scroll = vi.fn()
      Element.prototype.scrollIntoView = scroll
      return scroll
    }

    it('fetches the linked article, shows it and scrolls to it', async () => {
      window.location.hash = '#article-777'
      const scroll = withScroll()
      serve((url) =>
        url.startsWith('/api/kb?article=777')
          ? page({ articles: [article(777)], nextCursor: null })
          : page({ articles: range(1, 50), nextCursor: 'next', counts })
      )
      await mountPage()
      await screen.findByText('Question 777')
      await waitFor(() => expect(scroll).toHaveBeenCalled())
      expect(listUrls()).toContain('/api/kb?article=777')
    })

    it('does not repeat the article when a later page contains it', async () => {
      const user = userEvent.setup()
      window.location.hash = '#article-777'
      withScroll()
      serve((url) => {
        if (url.startsWith('/api/kb?article=777')) return page({ articles: [article(777)], nextCursor: null })
        if (url.includes('cursor=')) return page({ articles: [article(777), article(51)], nextCursor: null })
        return page({ articles: range(1, 50), nextCursor: 'next', counts })
      })
      await mountPage()
      await screen.findByText('Question 777')
      await user.click(screen.getByRole('button', { name: 'Load more' }))
      await screen.findByText('Question 51')
      expect(questions().filter((q) => q === 'Question 777')).toHaveLength(1)
    })

    it('does not ask for the article when it is already on the first page', async () => {
      window.location.hash = '#article-3'
      withScroll()
      serve(() => page({ articles: range(1, 5), nextCursor: null, counts }))
      await mountPage()
      expect(listUrls().some((u) => u.includes('article='))).toBe(false)
    })

    it('scrolls to the linked article once, not again when more articles load', async () => {
      const user = userEvent.setup()
      window.location.hash = '#article-777'
      const scroll = withScroll()
      serve((url) => {
        if (url.startsWith('/api/kb?article=777')) return page({ articles: [article(777)], nextCursor: null })
        if (url.includes('cursor=')) return page({ articles: range(51, 55), nextCursor: null })
        return page({ articles: range(1, 50), nextCursor: 'next', counts })
      })
      await mountPage()
      await waitFor(() => expect(scroll).toHaveBeenCalledTimes(1))
      await user.click(screen.getByRole('button', { name: 'Load more' }))
      await screen.findByText('Question 55')
      expect(scroll).toHaveBeenCalledTimes(1)
    })

    it('does not ask for the article again once a filter is applied', async () => {
      const user = userEvent.setup()
      window.location.hash = '#article-777'
      withScroll()
      serve((url) =>
        url.startsWith('/api/kb?article=777')
          ? page({ articles: [article(777)], nextCursor: null })
          : page({ articles: range(1, 5), nextCursor: null, counts })
      )
      await mountPage()
      await screen.findByText('Question 777')
      await user.selectOptions(screen.getByRole('combobox', { name: /show/i }), 'needs_review')
      await waitFor(() => expect(listUrls().at(-1)).toBe('/api/kb?limit=50&sort=newest&review=needs_review'))
      expect(listUrls().filter((u) => u.includes('article='))).toHaveLength(1)
    })

    it('shows the first page without the linked article when that request fails', async () => {
      window.location.hash = '#article-777'
      withScroll()
      serve((url) =>
        url.startsWith('/api/kb?article=777')
          ? Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({ error: 'x' }) } as Response)
          : page({ articles: range(1, 5), nextCursor: null, counts })
      )
      await mountPage()
      expect(questions()).toHaveLength(5)
      expect(screen.queryByRole('alert')).toBeNull()
    })
  })

  it('shows an alert when the first page fails after a filter change', async () => {
    const user = userEvent.setup()
    serve((url) =>
      url.includes('review=needs_review')
        ? Promise.resolve({ ok: false, status: 500, json: () => Promise.resolve({ error: 'x' }) } as Response)
        : page({ articles: range(1, 3), nextCursor: null, counts })
    )
    await mountPage()
    await user.selectOptions(screen.getByRole('combobox', { name: /show/i }), 'needs_review')
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('Could not load articles. Try again.')
  })

  it('shows the loaded count, not a larger stale total, when everything fit on one page', async () => {
    serve(() => page({ articles: range(1, 3), nextCursor: null, counts: { all: 120, needs_review: 0, superseded: 0 } }))
    await mountPage()
    expect(screen.getByText(/3 articles/)).toBeTruthy()
    expect(screen.queryByText(/of 120/)).toBeNull()
  })
  it('keeps keyboard focus on Load more after the next page is appended', async () => {
    serve((url) => {
      if (url.includes('cursor=')) {
        // Browsers drop focus from a button that is disabled while it loads.
        ;(document.activeElement as HTMLElement | null)?.blur()
        return page({ articles: range(51, 60), nextCursor: 'later' })
      }
      return page({ articles: range(1, 50), nextCursor: 'next', counts })
    })
    await mountPage()
    screen.getByRole('button', { name: 'Load more' }).focus()
    await userEvent.keyboard('{Enter}')
    await screen.findByText('Question 60')
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Load more' })))
  })

  it('does not repeat an article that appears on two pages', async () => {
    const user = userEvent.setup()
    serve((url) =>
      url.includes('cursor=')
        ? page({ articles: range(50, 52), nextCursor: null })
        : page({ articles: range(1, 50), nextCursor: 'next', counts })
    )
    await mountPage()
    await user.click(screen.getByRole('button', { name: 'Load more' }))
    await screen.findByText('Question 52')
    expect(questions()).toHaveLength(52)
  })

  it('shows an alert, and no empty-list message, when the first page fails to load', async () => {
    serve(() => Promise.resolve({ ok: false, status: 500, json: () => Promise.resolve({ error: 'x' }) } as Response))
    const { default: KBPage } = await import('@/app/(dashboard)/kb/page')
    render(<KBPage />)
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('Could not load articles. Try again.')
    expect(screen.queryByText('No articles match.')).toBeNull()
  })

  it('says so when a review filter has no articles', async () => {
    const user = userEvent.setup()
    serve((url) =>
      url.includes('review=needs_review')
        ? page({ articles: [], nextCursor: null, counts })
        : page({ articles: range(1, 3), nextCursor: null, counts })
    )
    await mountPage()
    await user.selectOptions(screen.getByRole('combobox', { name: /show/i }), 'needs_review')
    await screen.findByText('No articles need review.')
  })

  it('drops the selection of articles that a new filter takes off the screen', async () => {
    const user = userEvent.setup()
    serve((url) =>
      url.includes('review=needs_review')
        ? page({ articles: [article(900)], nextCursor: null, counts })
        : page({ articles: range(1, 3), nextCursor: null, counts })
    )
    await mountPage()
    await user.click(screen.getAllByRole('checkbox').at(-1)!)
    expect(screen.getByRole('button', { name: 'Delete selected' })).toBeTruthy()
    await user.selectOptions(screen.getByRole('combobox', { name: /show/i }), 'needs_review')
    await screen.findByText('Question 900')
    expect(screen.queryByRole('button', { name: 'Delete selected' })).toBeNull()
  })

  it('shows only the loaded count, not the workspace total, while resolutions only is ticked', async () => {
    const user = userEvent.setup()
    serve((url) =>
      url.includes('resolutions=1')
        ? page({ articles: range(1, 3), nextCursor: null, counts })
        : page({ articles: range(1, 50), nextCursor: 'next', counts })
    )
    await mountPage()
    expect(screen.getByText('50 of 120 articles')).toBeTruthy()
    await user.click(screen.getByRole('checkbox', { name: /saved resolutions only/i }))
    await waitFor(() => expect(screen.getByText('3 articles')).toBeTruthy())
    expect(screen.queryByText(/of 120/)).toBeNull()
  })

  describe('with a search', () => {
    it('hides Load more and drops a page that was still loading when the search ran', async () => {
      const user = userEvent.setup()
      let releaseMore: (r: Response) => void = () => {}
      serve((url) => {
        if (url.includes('cursor=')) return new Promise<Response>((r) => { releaseMore = r })
        return page({ articles: range(1, 50), nextCursor: 'next', counts })
      })
      const base = h.fetchMock.getMockImplementation()!
      h.fetchMock.mockImplementation((url: string, init?: { body?: string }) =>
        url.startsWith('/api/kb/search') ? json({ results: [article(500)] }) : base(url, init)
      )
      await mountPage()
      await user.click(screen.getByRole('button', { name: 'Load more' }))
      await user.type(screen.getByPlaceholderText('Search the knowledge base…'), 'billing')
      await user.click(screen.getByRole('button', { name: 'Search' }))
      await screen.findByText('Question 500')
      await act(async () => {
        releaseMore(await page({ articles: range(51, 60), nextCursor: 'later' }))
      })
      expect(questions()).toEqual(['Question 500'])
      expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull()
    })
  })
})

describe('paging', () => {
  const counts = { all: 120, needs_review: 0, superseded: 0 }
  const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => article(from + i))
  const questions = () => screen.queryAllByText(/^Question \d+$/).map((el) => el.textContent)

  function serve(list: (url: string) => Promise<Response>) {
    h.fetchMock.mockImplementation((url: string) => {
      if (url.startsWith('/api/kb?')) return list(url)
      if (url.startsWith('/api/kb/sources')) return json({ sources: [], nextCursor: null, totals: { sources: 0, chunks: 0 } })
      if (url === '/api/github/repos') return json([])
      return json({ counts: {} })
    })
  }

  async function mountPage() {
    const { default: KBPage } = await import('@/app/(dashboard)/kb/page')
    render(<KBPage />)
    await screen.findByText('Question 1')
  }

  it('loads an article past the first page when only the hash changes', async () => {
    Element.prototype.scrollIntoView = vi.fn()
    serve((url) =>
      url.startsWith('/api/kb?article=777')
        ? json({ articles: [article(777)], nextCursor: null })
        : json({ articles: range(1, 50), nextCursor: 'next', counts })
    )
    await mountPage()
    expect(questions()).not.toContain('Question 777')
    await act(async () => {
      window.location.hash = '#article-777'
      window.dispatchEvent(new HashChangeEvent('hashchange'))
    })
    await screen.findByText('Question 777')
    const linked = h.fetchMock.mock.calls.filter(([u]) => String(u).includes('article=777'))
    expect(linked).toHaveLength(1)
  })

  it('does not let Load more page through the old list when a filter change fails to load', async () => {
    const user = userEvent.setup()
    serve((url) =>
      url.includes('review=needs_review')
        ? Promise.resolve({ ok: false, status: 500, json: () => Promise.resolve({}) } as Response)
        : json({ articles: range(1, 50), nextCursor: 'old-cursor', counts })
    )
    await mountPage()
    await user.selectOptions(screen.getByRole('combobox', { name: /show/i }), 'needs_review')
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('Could not load articles. Try again.')
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull()
    expect(questions()).toEqual([])
    expect(h.fetchMock.mock.calls.some(([u]) => String(u).includes('cursor='))).toBe(false)
  })
})
