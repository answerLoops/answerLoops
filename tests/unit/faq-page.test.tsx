// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { FAQSnapshot } from '@/types'
import FAQPage from '@/app/(dashboard)/faq/page'

/**
 * The FAQ page: the published FAQ is what the workspace serves; a generated
 * FAQ waits as a draft that owners and admins publish or discard. Members see
 * both but get no buttons that change anything.
 */

const fetchMock = vi.hoisted(() => vi.fn())
vi.stubGlobal('fetch', fetchMock)

const snapshot = (over: Partial<FAQSnapshot>): FAQSnapshot => ({
  id: 1,
  week_start: '2026-11-23',
  week_end: '2026-11-29',
  content: '# FAQ',
  ticket_count: 3,
  generated_at: '2026-11-24T10:00:00.000Z',
  status: 'published',
  published_at: '2026-11-24T11:00:00.000Z',
  ...over,
})

const json = (body: unknown, status = 200) =>
  Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body) } as Response)

const live = snapshot({ id: 40, content: 'Live FAQ text' })
const draft = snapshot({ id: 41, content: 'Draft FAQ text', status: 'draft', published_at: null })

// Routes each request by URL and method; `state` is what GET /api/faq returns.
function serve(state: { live: FAQSnapshot | null; draft: FAQSnapshot | null; can_manage: boolean }, overrides: Record<string, () => Promise<Response>> = {}) {
  fetchMock.mockImplementation((url: string, init?: RequestInit) => {
    const key = `${init?.method ?? 'GET'} ${url}`
    if (overrides[key]) return overrides[key]()
    if (key === 'GET /api/faq') return json(state)
    return json({ ok: true })
  })
}

beforeEach(() => {
  fetchMock.mockReset()
})

describe('FAQ page', () => {
  it('shows the draft for review above the published FAQ, with Publish and Discard for a manager', async () => {
    serve({ live, draft, can_manage: true })
    render(<FAQPage />)

    const draftPanel = await screen.findByTestId('faq-draft')
    expect(draftPanel).toHaveTextContent('Draft, not published')
    expect(draftPanel).toHaveTextContent('Draft FAQ text')
    expect(screen.getByTestId('faq-live')).toHaveTextContent('Live FAQ text')
    expect(screen.getByRole('button', { name: 'Publish' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Discard' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Generate a new draft' })).toBeEnabled()
  })

  it('gives a member no buttons that change the FAQ', async () => {
    serve({ live, draft, can_manage: false })
    render(<FAQPage />)

    await screen.findByTestId('faq-draft')
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('tells a member with nothing published that an owner or admin can generate one', async () => {
    serve({ live: null, draft: null, can_manage: false })
    render(<FAQPage />)

    expect(await screen.findByText('An owner or admin can generate one.')).toBeInTheDocument()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('publishes the draft and shows it as the live FAQ', async () => {
    const state = { live, draft: draft as FAQSnapshot | null, can_manage: true }
    serve(state, {
      'POST /api/faq/drafts/41/publish': () => {
        state.live = { ...draft, status: 'published', published_at: '2026-11-29T12:00:00.000Z' }
        state.draft = null
        return json({ ok: true, snapshot_id: 41 })
      },
    })
    render(<FAQPage />)

    await userEvent.click(await screen.findByRole('button', { name: 'Publish' }))
    await waitFor(() => expect(screen.queryByTestId('faq-draft')).toBeNull())
    expect(screen.getByTestId('faq-live')).toHaveTextContent('Draft FAQ text')
    expect(fetchMock).toHaveBeenCalledWith('/api/faq/drafts/41/publish', { method: 'POST' })
  })

  it('discards the draft and keeps the published FAQ', async () => {
    const state = { live, draft: draft as FAQSnapshot | null, can_manage: true }
    serve(state, {
      'DELETE /api/faq/drafts/41': () => {
        state.draft = null
        return json({ ok: true })
      },
    })
    render(<FAQPage />)

    await userEvent.click(await screen.findByRole('button', { name: 'Discard' }))
    await waitFor(() => expect(screen.queryByTestId('faq-draft')).toBeNull())
    expect(screen.getByTestId('faq-live')).toHaveTextContent('Live FAQ text')
  })

  it('generates a draft from the empty state', async () => {
    const state = { live: null as FAQSnapshot | null, draft: null as FAQSnapshot | null, can_manage: true }
    serve(state, {
      'POST /api/faq/generate': () => {
        state.draft = draft
        return json({ ok: true, draft_id: 41, ticket_count: 3 })
      },
    })
    render(<FAQPage />)

    await userEvent.click(await screen.findByRole('button', { name: "Generate a draft from this week's tickets" }))
    expect(await screen.findByTestId('faq-draft')).toHaveTextContent('Draft FAQ text')
    expect(screen.queryByTestId('faq-live')).toBeNull()
  })

  it('shows the server error when publishing fails, and keeps the draft', async () => {
    serve({ live, draft, can_manage: true }, {
      'POST /api/faq/drafts/41/publish': () => json({ error: 'That draft is no longer waiting for review.' }, 404),
    })
    render(<FAQPage />)

    await userEvent.click(await screen.findByRole('button', { name: 'Publish' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('That draft is no longer waiting for review.')
    expect(screen.getByTestId('faq-draft')).toBeInTheDocument()
  })

  it('shows the error and leaves Loading when the FAQ cannot be read', async () => {
    fetchMock.mockImplementation(() => json({ error: 'You do not have permission to do that.' }, 403))
    render(<FAQPage />)

    expect(await screen.findByRole('alert')).toHaveTextContent('You do not have permission to do that.')
    expect(screen.queryByText('Loading…')).toBeNull()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('disables every action while one is running', async () => {
    let finish: (r: Response) => void = () => {}
    serve({ live, draft, can_manage: true }, {
      'POST /api/faq/drafts/41/publish': () => new Promise<Response>((r) => { finish = r }),
    })
    render(<FAQPage />)

    await userEvent.click(await screen.findByRole('button', { name: 'Publish' }))
    expect(screen.getByRole('button', { name: 'Publishing…' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Discard' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Generate a new draft' })).toBeDisabled()
    finish({ ok: true, status: 200, json: () => Promise.resolve({ ok: true }) } as Response)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Publish' })).toBeEnabled())
  })
})
