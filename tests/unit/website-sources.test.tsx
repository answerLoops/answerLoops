// @vitest-environment happy-dom
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WebsiteSources, type WebsiteSource } from '@/components/kb/website-sources'

const site: WebsiteSource = {
  id: 23,
  rootUrl: 'https://docs.example.org',
  pathPrefix: '/guide',
  status: 'active',
  pagesFound: 12,
  counts: { ingested: 7, failed: 3, pending: 2, overCap: 0, skipped: 0 },
  articleCount: 28,
  job: null,
}

const running = { ...site, job: { status: 'running', phase: 'reading', progress: 7, total: 12 } } satisfies WebsiteSource
const ok = () => new Response(JSON.stringify({ ok: true }), { status: 202, headers: { 'Content-Type': 'application/json' } })
const request = vi.fn<typeof fetch>()

beforeEach(() => {
  request.mockReset()
  request.mockImplementation(async () => ok())
  vi.stubGlobal('fetch', request)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('website sources', () => {
  it('shows ordinary members the site and its progress without management controls', () => {
    render(<WebsiteSources sites={[running]} canManage={false} onChanged={vi.fn()} />)
    expect(screen.getByText(/docs\.example\.org\/guide/)).toBeInTheDocument()
    expect(screen.getByText(/Reading pages · 7 of 12/)).toBeInTheDocument()
    for (const name of ['Stop', 'Retry failed', 'Delete site']) {
      expect(screen.queryByRole('button', { name })).not.toBeInTheDocument()
    }
    expect(request).not.toHaveBeenCalled()
  })

  it('requests that the active job stop and refreshes the list after success', async () => {
    const user = userEvent.setup()
    const onChanged = vi.fn()
    const { rerender } = render(<WebsiteSources sites={[running]} canManage onChanged={onChanged} />)
    await user.click(screen.getByRole('button', { name: 'Stop' }))
    expect(request).toHaveBeenCalledWith('/api/kb/sites/23/cancel', expect.objectContaining({ method: 'POST' }))
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1))

    rerender(<WebsiteSources sites={[site]} canManage onChanged={onChanged} />)
    expect(screen.queryByRole('button', { name: 'Stop' })).not.toBeInTheDocument()
  })

  it('asks the site retry route for previously failed pages', async () => {
    const user = userEvent.setup()
    const onChanged = vi.fn()
    render(<WebsiteSources sites={[site]} canManage onChanged={onChanged} />)
    await user.click(screen.getByRole('button', { name: 'Retry failed' }))
    expect(request).toHaveBeenCalledWith('/api/kb/sites/23/retry', expect.objectContaining({ method: 'POST' }))
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1))
  })

  it('portals the delete confirmation and sends the request only after confirmation', async () => {
    const user = userEvent.setup()
    const onChanged = vi.fn()
    const { container } = render(<div style={{ transform: 'translateX(0)' }}>
      <WebsiteSources sites={[site]} canManage onChanged={onChanged} />
    </div>)
    await user.click(screen.getByRole('button', { name: 'Delete site' }))
    const dialog = screen.getByRole('dialog')
    expect(document.body).toContainElement(dialog)
    expect(container).not.toContainElement(dialog)
    expect(within(dialog).getByText('Delete this site and its 28 articles?')).toBeInTheDocument()
    expect(request).not.toHaveBeenCalled()

    await user.click(within(dialog).getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(request).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: 'Delete site' }))
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: /^delete(?: site)?$/i }))
    expect(request).toHaveBeenCalledWith('/api/kb/sites/23', expect.objectContaining({ method: 'DELETE' }))
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1))
    expect(screen.getByText('Deleting…')).toBeInTheDocument()
  })

  it.each([
    { action: 'Retry failed', path: '/api/kb/sites/23/retry', method: 'POST' },
    { action: 'Delete site', path: '/api/kb/sites/23', method: 'DELETE' },
  ])('reports a failed $action request and lets the owner try again', async ({ action, path, method }) => {
    const user = userEvent.setup()
    const onChanged = vi.fn()
    const serviceError = 'Website actions are temporarily unavailable.'
    request.mockResolvedValueOnce(new Response(JSON.stringify({ error: serviceError }), {
      status: 503, headers: { 'Content-Type': 'application/json' },
    }))
    render(<WebsiteSources sites={[site]} canManage onChanged={onChanged} />)
    if (method === 'DELETE') await user.click(screen.getByRole('button', { name: action }))
    const controls = method === 'DELETE' ? within(screen.getByRole('dialog')) : screen

    await user.click(controls.getByRole('button', { name: action }))
    expect(await controls.findByRole('alert')).toHaveTextContent(serviceError)
    expect(onChanged).not.toHaveBeenCalled()
    expect(request).toHaveBeenCalledTimes(1)

    await user.click(controls.getByRole('button', { name: action }))
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1))
    expect(request).toHaveBeenNthCalledWith(1, path, expect.objectContaining({ method }))
    expect(request).toHaveBeenNthCalledWith(2, path, expect.objectContaining({ method }))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('shows a site already being deleted without offering another action', () => {
    render(<WebsiteSources sites={[{ ...site, status: 'deleting' }]} canManage onChanged={vi.fn()} />)
    expect(screen.getByText('Deleting…')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Delete site' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Retry failed' })).not.toBeInTheDocument()
  })

  it('shows the first 20 failed pages and renders their titles as text', async () => {
    const user = userEvent.setup()
    const literalTitle = '<img src="marker.png">'
    const failedPages = Array.from({ length: 21 }, (_, offset) => ({
      url: `https://docs.example.org/guide/${offset + 1}`,
      title: offset === 0 ? literalTitle : `Example page ${offset + 1}`,
      lastError: 'Could not read page',
    }))
    const { container } = render(<WebsiteSources
      sites={[{ ...site, pagesFound: 21, counts: { ...site.counts, failed: 21 }, failedPages }]}
      canManage={false}
      onChanged={vi.fn()}
    />)
    const failedPagesDisclosure = screen.getByText('Failed pages')
    expect(failedPagesDisclosure.closest('details')).not.toHaveAttribute('open')
    await user.click(failedPagesDisclosure)
    expect(failedPagesDisclosure.closest('details')).toHaveAttribute('open')
    expect(container).toHaveTextContent(literalTitle)
    expect(container.querySelector('img')).toBeNull()
    expect(screen.getByText('Example page 20')).toBeInTheDocument()
    expect(screen.queryByText('Example page 21')).not.toBeInTheDocument()
    expect(screen.getByText(/and 1 more/)).toBeInTheDocument()
  })
})
