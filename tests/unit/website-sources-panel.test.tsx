// @vitest-environment happy-dom
import { act, cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WebsiteSourcesPanel } from '@/components/kb/website-sources-panel'
import type { WebsiteSource } from '@/components/kb/website-sources'

const running: WebsiteSource = {
  id: 23,
  rootUrl: 'https://docs.example.org',
  pathPrefix: '/guide',
  status: 'active',
  pagesFound: 12,
  counts: { ingested: 7, failed: 3, pending: 2, overCap: 0, skipped: 0 },
  articleCount: 28,
  job: { status: 'running', progress: 7, total: 12 },
}

const request = vi.fn<typeof fetch>()

function sitesResponse(site: WebsiteSource, canManage = false) {
  return Response.json([site], { headers: { 'x-kb-sites-can-manage': String(canManage) } })
}

async function advance(milliseconds: number) {
  await act(async () => { await vi.advanceTimersByTimeAsync(milliseconds) })
}

beforeEach(() => {
  request.mockReset()
  vi.stubGlobal('fetch', request)
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('website sources panel', () => {
  it('shows a member the latest progress without website controls', async () => {
    request.mockResolvedValueOnce(sitesResponse(running))
    render(<WebsiteSourcesPanel onContentChanged={vi.fn()} />)

    expect(await screen.findByText('Reading pages · 7 of 12')).toBeInTheDocument()
    expect(screen.getByText('https://docs.example.org/guide')).toBeInTheDocument()
    expect(request.mock.calls[0]?.[0]).toBe('/api/kb/sites')
    expect(screen.queryByRole('button', { name: 'Stop' })).not.toBeInTheDocument()
  })

  it('waits for each response, refreshes changed content, and stops polling a finished job', async () => {
    vi.useFakeTimers()
    const initial = Promise.withResolvers<Response>()
    const onContentChanged = vi.fn()
    request
      .mockReturnValueOnce(initial.promise)
      .mockResolvedValueOnce(sitesResponse({
        ...running, articleCount: 30, job: { status: 'running', progress: 8, total: 12 },
      }))
      .mockResolvedValueOnce(sitesResponse({
        ...running, articleCount: 30, job: { status: 'succeeded', progress: 12, total: 12, syncedCount: 30 },
      }))
    render(<WebsiteSourcesPanel onContentChanged={onContentChanged} />)

    await advance(6_000)
    expect(request).toHaveBeenCalledTimes(1)
    await act(async () => { initial.resolve(sitesResponse(running)) })
    expect(screen.getByText('Reading pages · 7 of 12')).toBeInTheDocument()
    expect(onContentChanged).not.toHaveBeenCalled()

    await advance(2_999)
    expect(request).toHaveBeenCalledTimes(1)
    await advance(1)
    expect(screen.getByText('Reading pages · 8 of 12')).toBeInTheDocument()
    expect(onContentChanged).toHaveBeenCalledTimes(1)

    await advance(3_000)
    expect(screen.getByText('Imported 30 articles from 7 pages.')).toBeInTheDocument()
    expect(onContentChanged).toHaveBeenCalledTimes(2)

    await advance(6_000)
    expect(request).toHaveBeenCalledTimes(3)
  })

  it('lets an admin stop an active import and refreshes the list on success', async () => {
    const user = userEvent.setup()
    request
      .mockResolvedValueOnce(sitesResponse(running, true))
      .mockResolvedValueOnce(new Response(null, { status: 202 }))
      .mockResolvedValueOnce(sitesResponse({
        ...running, job: { status: 'cancelled', progress: 7, total: 12 },
      }, true))
    render(<WebsiteSourcesPanel onContentChanged={vi.fn()} />)

    const stop = await screen.findByRole('button', { name: 'Stop' })
    expect(screen.getByRole('button', { name: 'Delete site' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Retry failed' })).not.toBeInTheDocument()
    await user.click(stop)

    expect(request).toHaveBeenNthCalledWith(2, '/api/kb/sites/23/cancel', expect.objectContaining({ method: 'POST' }))
    expect(await screen.findByText('Stopped')).toBeInTheDocument()
    expect(request.mock.calls[2]?.[0]).toBe('/api/kb/sites')
    expect(screen.queryByRole('button', { name: 'Stop' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Retry failed' })).toBeInTheDocument()
  })

  it('lets an admin retry failed pages and delete a finished site', async () => {
    const user = userEvent.setup()
    const finished = { ...running, job: { status: 'succeeded' as const, progress: 12, total: 12, syncedCount: 28 } }
    request
      .mockResolvedValueOnce(sitesResponse(finished, true))
      .mockResolvedValueOnce(new Response(null, { status: 202 }))
      .mockResolvedValueOnce(sitesResponse(finished, true))
      .mockResolvedValueOnce(new Response(null, { status: 202 }))
      .mockResolvedValueOnce(sitesResponse({ ...finished, status: 'deleting' }, true))
    render(<WebsiteSourcesPanel onContentChanged={vi.fn()} />)

    await user.click(await screen.findByRole('button', { name: 'Retry failed' }))
    expect(request).toHaveBeenNthCalledWith(2, '/api/kb/sites/23/retry', expect.objectContaining({ method: 'POST' }))

    await user.click(await screen.findByRole('button', { name: 'Delete site' }))
    expect(screen.getByText('Delete this site and its 28 articles?')).toBeInTheDocument()
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete site' }))
    expect(request).toHaveBeenNthCalledWith(4, '/api/kb/sites/23', expect.objectContaining({ method: 'DELETE' }))
    expect(await screen.findByText('Deleting…')).toBeInTheDocument()
  })

  it('reloads the list when the page says an import was queued', async () => {
    request
      .mockResolvedValueOnce(Response.json([], { headers: { 'x-kb-sites-can-manage': 'true' } }))
      .mockResolvedValueOnce(sitesResponse({ ...running, job: { status: 'queued', progress: 0, total: 0 } }, true))
    const { rerender } = render(<WebsiteSourcesPanel onContentChanged={vi.fn()} refreshKey={0} />)
    await act(async () => {})
    expect(request).toHaveBeenCalledTimes(1)
    expect(screen.queryByText('https://docs.example.org/guide')).not.toBeInTheDocument()

    rerender(<WebsiteSourcesPanel onContentChanged={vi.fn()} refreshKey={1} />)
    expect(await screen.findByText('https://docs.example.org/guide')).toBeInTheDocument()
    expect(request).toHaveBeenCalledTimes(2)
  })

  it('retries a failed initial website list request', async () => {
    const user = userEvent.setup()
    request
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(sitesResponse({ ...running, job: null }))
    render(<WebsiteSourcesPanel onContentChanged={vi.fn()} />)

    expect(await screen.findByText('Could not load websites.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Try again' }))

    expect(await screen.findByText('https://docs.example.org/guide')).toBeInTheDocument()
    expect(screen.queryByText('Could not load websites.')).not.toBeInTheDocument()
    expect(request).toHaveBeenCalledTimes(2)
  })
})
