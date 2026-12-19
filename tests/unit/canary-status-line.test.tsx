// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { CanaryStatusLine, canaryStatusText, summarizeCanaries } from '@/components/kb/canary-status-line'

/**
 * The one-line canary summary on the GitHub and Notion cards: the pure counts
 * and wording, and the component's fetch, colors, link and refresh. fetch is
 * faked for /api/kb/canaries.
 */

const h = vi.hoisted(() => ({ fetchMock: vi.fn() }))
vi.stubGlobal('fetch', h.fetchMock)

type Outcome = 'pass' | 'fail' | 'error'
const c = (outcome: Outcome | null, editedSince = false) => ({ lastResult: outcome ? { outcome, editedSince } : null })

const json = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status }))
const serve = (fn: () => Promise<Response>) => h.fetchMock.mockImplementation(fn)
const canaryGets = () => h.fetchMock.mock.calls.filter(([u]) => u === '/api/kb/canaries').length

beforeEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('summarizeCanaries', () => {
  it('counts pass, fail and error separately, and skips unchecked and edited-since', () => {
    expect(
      summarizeCanaries([c('pass'), c('pass'), c('fail'), c('error'), c(null), c('fail', true), c('pass', true)])
    ).toEqual({ total: 7, passing: 2, failing: 1, couldNotCheck: 1 })
  })

  it('is all zeros for no canaries', () => {
    expect(summarizeCanaries([])).toEqual({ total: 0, passing: 0, failing: 0, couldNotCheck: 0 })
  })
})

describe('canaryStatusText', () => {
  it.each([
    [{ total: 0, passing: 0, failing: 0, couldNotCheck: 0 }, null],
    [{ total: 1, passing: 0, failing: 1, couldNotCheck: 0 }, '1 of 1 canary question is failing'],
    [{ total: 4, passing: 1, failing: 1, couldNotCheck: 0 }, '1 of 4 canary questions is failing'],
    [{ total: 4, passing: 0, failing: 3, couldNotCheck: 0 }, '3 of 4 canary questions are failing'],
    [{ total: 1, passing: 0, failing: 0, couldNotCheck: 0 }, '1 canary question, not checked yet'],
    [{ total: 3, passing: 0, failing: 0, couldNotCheck: 0 }, '3 canary questions, not checked yet'],
    [{ total: 1, passing: 1, failing: 0, couldNotCheck: 0 }, '1 of 1 canary question passes'],
    [{ total: 5, passing: 2, failing: 0, couldNotCheck: 0 }, '2 of 5 canary questions pass'],
    [{ total: 2, passing: 0, failing: 0, couldNotCheck: 2 }, "2 of 2 canary questions couldn't be checked"],
    [{ total: 3, passing: 1, failing: 0, couldNotCheck: 2 }, '1 of 3 canary questions passes'],
    [{ total: 3, passing: 0, failing: 1, couldNotCheck: 2 }, '1 of 3 canary questions is failing'],
  ])('%j reads %j', (snapshot, text) => {
    expect(canaryStatusText(snapshot)).toBe(text)
  })
})

describe('CanaryStatusLine', () => {
  it('renders nothing when the workspace has no canaries', async () => {
    serve(() => json({ canaries: [] }))
    const { container } = render(<CanaryStatusLine />)
    await waitFor(() => expect(canaryGets()).toBe(1))
    await act(async () => {})
    expect(container.innerHTML).toBe('')
  })

  it.each([
    ['refused', () => json({ error: 'nope' }, 403)],
    ['malformed', () => json({ canaries: 'nope' })],
    ['offline', () => Promise.reject(new TypeError('Failed to fetch'))],
  ])('renders nothing when the request is %s', async (_label, fn) => {
    serve(fn)
    const { container } = render(<CanaryStatusLine />)
    await waitFor(() => expect(canaryGets()).toBe(1))
    await act(async () => {})
    expect(container.innerHTML).toBe('')
  })

  it('shows a failing state in red with a "See what changed" link', async () => {
    serve(() => json({ canaries: [c('fail'), c('pass'), c('pass')] }))
    render(<CanaryStatusLine className="mt-2" />)
    const link = await screen.findByRole('link', { name: 'See what changed' })
    expect(link.getAttribute('href')).toBe('/kb?tab=canaries')
    const line = link.closest('p') as HTMLElement
    expect(line).toHaveTextContent('1 of 3 canary questions is failing. See what changed')
    expect(line.className).toMatch(/text-red-700/)
    expect(line.className).toMatch(/mt-2/)
    expect(screen.queryByRole('link', { name: 'View canary questions' })).toBeNull()
  })

  it('shows a passing state in grey with a "View canary questions" link', async () => {
    serve(() => json({ canaries: [c('pass'), c('pass')] }))
    render(<CanaryStatusLine />)
    const link = await screen.findByRole('link', { name: 'View canary questions' })
    expect(link.getAttribute('href')).toBe('/kb?tab=canaries')
    const line = link.closest('p') as HTMLElement
    expect(line).toHaveTextContent('2 of 2 canary questions pass. View canary questions')
    expect(line.className).toMatch(/text-gray-500/)
    expect(line.className).not.toMatch(/text-red-700/)
  })

  it('says the canaries have not been checked yet, without the failing color', async () => {
    serve(() => json({ canaries: [c(null), c('fail', true)] }))
    render(<CanaryStatusLine />)
    const link = await screen.findByRole('link', { name: 'View canary questions' })
    expect(link.closest('p')).toHaveTextContent('2 canary questions, not checked yet.')
  })

  it('loads again when refreshKey changes, and not on other re-renders', async () => {
    let list = [c('pass')]
    serve(() => json({ canaries: list }))
    const view = render(<CanaryStatusLine refreshKey={0} />)
    await screen.findByText(/1 of 1 canary question passes/)
    view.rerender(<CanaryStatusLine refreshKey={0} className="x" />)
    await act(async () => {})
    expect(canaryGets()).toBe(1)

    list = [c('fail')]
    view.rerender(<CanaryStatusLine refreshKey={1} />)
    expect(await screen.findByRole('link', { name: 'See what changed' })).toBeInTheDocument()
    expect(screen.getByText(/1 of 1 canary question is failing/)).toBeInTheDocument()
    expect(canaryGets()).toBe(2)
  })

  it('keeps the last line when a refresh fails', async () => {
    let fail = false
    serve(() => (fail ? Promise.reject(new TypeError('Failed to fetch')) : json({ canaries: [c('pass')] })))
    const view = render(<CanaryStatusLine refreshKey={0} />)
    await screen.findByText(/canary question passes/)
    fail = true
    view.rerender(<CanaryStatusLine refreshKey={1} />)
    await waitFor(() => expect(canaryGets()).toBe(2))
    await act(async () => {})
    expect(screen.getByText(/canary question passes/)).toBeInTheDocument()
  })
})
