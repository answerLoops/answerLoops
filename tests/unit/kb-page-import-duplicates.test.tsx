// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

/**
 * The KB page's file upload and URL import results when some imported content
 * was already in the knowledge base (exact duplicates). The result line says
 * how many sections were left out, an import that only found duplicates is not
 * styled as a failure, and the upload route's 409 is shown as the error.
 */

const h = vi.hoisted(() => ({
  fetchMock: vi.fn(),
  ingestUrlAction: vi.fn(),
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
vi.mock('@/lib/actions/kb', () => ({ getTicketDraftAction: vi.fn() }))
vi.mock('@/lib/actions/ingest-url', () => ({ ingestUrlAction: h.ingestUrlAction }))
vi.mock('@/lib/kb/sync-client', () => ({ runKbSync: vi.fn() }))

vi.stubGlobal('fetch', h.fetchMock)

function json(body: unknown, ok = true, status = ok ? 200 : 400) {
  return Promise.resolve({ ok, status, json: () => Promise.resolve(body) } as Response)
}

/** Every page load request returns an empty list; the upload route returns `upload`. */
function route(upload: () => Promise<Response>) {
  h.fetchMock.mockImplementation((url: string) => {
    if (url === '/api/kb/upload') return upload()
    if (url === '/api/kb/review?limit=0') return json({ counts: { pending: 0 } })
    if (url.startsWith('/api/kb?')) return json({ articles: [], nextCursor: null, counts: { all: 0, needs_review: 0, superseded: 0 } })
    if (url.startsWith('/api/kb/sources')) return json({ sources: [], nextCursor: null, totals: { sources: 0, chunks: 0 } })
    return json({})
  })
}

async function renderPage() {
  const { default: KBPage } = await import('@/app/(dashboard)/kb/page')
  render(<KBPage />)
  await waitFor(() => expect(h.fetchMock).toHaveBeenCalledWith('/api/kb/review?limit=0'))
  await act(async () => {})
}

async function uploadFile(name = 'guide.md') {
  await userEvent.click(screen.getByRole('button', { name: 'Upload file' }))
  const input = document.querySelector('input[type="file"]') as HTMLInputElement
  const file = new File(['# Guide'], name, { type: 'text/markdown' })
  await userEvent.setup({ applyAccept: false }).upload(input, file)
}

async function importUrl() {
  await userEvent.click(screen.getByRole('button', { name: 'Import URL' }))
  await userEvent.setup().type(screen.getByPlaceholderText('https://docs.example.com'), 'https://docs.example.com')
  fireEvent.submit(screen.getByRole('button', { name: 'Import' }).closest('form')!)
}

// Load these once while the file is collected. Cold-loading them can take
// several seconds on a busy machine, and inside the first test that load
// counts against the test's 5s timeout. Later imports in this file reuse the
// packages loaded here.
await import('@/app/(dashboard)/kb/page')

beforeEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('file upload result', () => {
  it('says how many sections were skipped, plural', async () => {
    route(() => json({ created: 4, duplicates: 3, filename: 'guide.md' }))
    await renderPage()
    await uploadFile()
    const line = await screen.findByText(/Ingested 4 chunks from guide\.md\./)
    expect(line.textContent).toContain('3 sections were already in your knowledge base, so they were not added again.')
    expect(line.className).toContain('text-green-600')
  })

  it('says it in the singular for one skipped section', async () => {
    route(() => json({ created: 2, duplicates: 1, filename: 'guide.md' }))
    await renderPage()
    await uploadFile()
    const line = await screen.findByText(/Ingested 2 chunks/)
    expect(line.textContent).toContain('1 section was already in your knowledge base, so it was not added again.')
  })

  it.each([[0], [undefined]])('says nothing about skipped sections when duplicates is %s', async (duplicates) => {
    route(() => json({ created: 2, duplicates, filename: 'guide.md' }))
    await renderPage()
    await uploadFile()
    const line = await screen.findByText(/Ingested 2 chunks from guide\.md\./)
    expect(line.textContent).not.toMatch(/already in your knowledge base/)
  })

  it('shows the upload route 409 as the error, in red, with no success line', async () => {
    const error = 'Everything in guide.md is already in your knowledge base, so nothing was added.'
    route(() => json({ error, duplicates: 5 }, false, 409))
    await renderPage()
    await uploadFile()
    const line = await screen.findByText(error)
    expect(line.className).toContain('text-red-500')
    expect(screen.queryByText(/Ingested/)).toBeNull()
    expect(screen.queryByText(/No chunks extracted/)).toBeNull()
  })
})

describe('URL import result', () => {
  it('appends the skipped-sections note to a single-page import', async () => {
    h.ingestUrlAction.mockResolvedValue({ created: 2, duplicates: 1 })
    route(() => json({}))
    await renderPage()
    await importUrl()
    const line = await screen.findByText(/Imported 2 articles/)
    expect(line.textContent).toContain('1 section was already in your knowledge base, so it was not added again.')
    expect(line.className).toContain('text-green-600')
  })

  it('tells the person a website import runs in the background', async () => {
    h.ingestUrlAction.mockResolvedValue({ queued: true, jobId: 3, siteId: 2 })
    route(() => json({}))
    await renderPage()
    await importUrl()
    const line = await screen.findByText(/Importing in the background/)
    expect(line.className).toContain('text-green-600')
    expect(screen.queryByText(/Imported 0 articles/)).toBeNull()
  })

  it('explains Entire site as a background import and no longer mentions a 25-page limit', async () => {
    route(() => json({}))
    await renderPage()
    await userEvent.click(screen.getByRole('button', { name: 'Import URL' }))
    expect(screen.queryByText(/Imports every page under this address/)).toBeNull()
    await userEvent.click(screen.getByLabelText('Entire site'))
    expect(screen.getByText('Imports every page under this address, up to 5,000. It runs in the background, so you can leave this page.')).toBeInTheDocument()
    expect(screen.queryByText(/up to 25 pages/)).toBeNull()
  })

  it('reloads the Websites list once a site import is queued', async () => {
    h.ingestUrlAction.mockResolvedValue({ queued: true, jobId: 3, siteId: 2 })
    route(() => json({}))
    await renderPage()
    const sitesCalls = () => h.fetchMock.mock.calls.filter(([url]) => url === '/api/kb/sites').length
    const before = sitesCalls()
    await importUrl()
    await screen.findByText(/Importing in the background/)
    await waitFor(() => expect(sitesCalls()).toBe(before + 1))
  })

  it('shows the single-page progress steps while a single page is being read', async () => {
    let finish: (value: unknown) => void = () => {}
    h.ingestUrlAction.mockReturnValue(new Promise((resolve) => { finish = resolve }))
    route(() => json({}))
    await renderPage()
    await importUrl()
    expect(await screen.findByText('Fetching content…')).toBeInTheDocument()
    expect((h.ingestUrlAction.mock.calls[0][1] as FormData).get('mode')).toBe('page')
    await act(async () => { finish({ created: 1 }) })
  })

  it('sends mode=site from the form when Entire site is chosen', async () => {
    h.ingestUrlAction.mockResolvedValue({ queued: true, jobId: 3, siteId: 2 })
    route(() => json({}))
    await renderPage()
    await userEvent.click(screen.getByRole('button', { name: 'Import URL' }))
    await userEvent.click(screen.getByLabelText('Entire site'))
    await userEvent.setup().type(screen.getByPlaceholderText('https://docs.example.com'), 'https://docs.example.com')
    fireEvent.submit(screen.getByRole('button', { name: 'Import' }).closest('form')!)
    await screen.findByText(/Importing in the background/)
    expect((h.ingestUrlAction.mock.calls[0][1] as FormData).get('mode')).toBe('site')
  })

  it('does not show the single-page progress steps while a website import is being queued', async () => {
    let finish: (value: unknown) => void = () => {}
    h.ingestUrlAction.mockReturnValue(new Promise((resolve) => { finish = resolve }))
    route(() => json({}))
    await renderPage()
    await userEvent.click(screen.getByRole('button', { name: 'Import URL' }))
    await userEvent.click(screen.getByLabelText('Entire site'))
    await userEvent.setup().type(screen.getByPlaceholderText('https://docs.example.com'), 'https://docs.example.com')
    fireEvent.submit(screen.getByRole('button', { name: 'Import' }).closest('form')!)
    await screen.findByRole('button', { name: 'Importing…' })
    expect(screen.queryByText('Fetching content…')).toBeNull()
    await act(async () => { finish({ queued: true, jobId: 1, siteId: 1 }) })
  })

  it('does not style an import as a failure when nothing was created only because everything was a duplicate', async () => {
    h.ingestUrlAction.mockResolvedValue({ created: 0, duplicates: 2 })
    route(() => json({}))
    await renderPage()
    await importUrl()
    const line = await screen.findByText(/Imported 0 articles/)
    expect(line.className).not.toContain('text-red-600')
    expect(line.className).toContain('text-green-600')
    expect(line.textContent).toContain('2 sections were already in your knowledge base')
  })

  it('still styles an import that created nothing and skipped no duplicates as a failure', async () => {
    h.ingestUrlAction.mockResolvedValue({ created: 0 })
    route(() => json({}))
    await renderPage()
    await importUrl()
    const line = await screen.findByText(/Imported 0 articles/)
    expect(line.className).toContain('text-red-600')
    expect(line.textContent).not.toMatch(/already in your knowledge base/)
  })
})
