// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { KnowledgeReadiness } from '@/lib/kb/readiness'

const h = vi.hoisted(() => ({
  finish: vi.fn<() => Promise<{ error?: string } | null>>(),
  push: vi.fn(),
  searchParams: '',
  ingest: vi.fn(),
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: h.push }),
  useSearchParams: () => new URLSearchParams(h.searchParams),
}))
vi.mock('@/lib/actions/onboarding', () => ({ updateWorkspaceNameAction: vi.fn(), completeOnboardingAction: h.finish }))
vi.mock('@/lib/actions/integrations', () => ({
  saveDiscordIntegrationAction: vi.fn(),
  saveDiscordGuildChannelsAction: vi.fn(),
  saveSlackChannelsAction: vi.fn(),
}))
vi.mock('@/lib/actions/ingest-url', () => ({ ingestUrlAction: h.ingest }))
vi.mock('@/lib/actions/widget', () => ({ getWidgetTokenAction: vi.fn() }))

import OnboardingWizard from '@/app/onboarding/wizard'

const importing = (progress = 0, total = 0): KnowledgeReadiness => ({ state: 'importing', source: 'acme/docs', progress, total })
const button = (name: string | RegExp) => screen.queryByRole('button', { name })

describe('onboarding: knowledge the workspace already has', () => {
  let reply: () => Promise<Response>
  const replyWith = (state: KnowledgeReadiness) => { reply = async () => Response.json(state) }
  const reads = () => vi.mocked(fetch).mock.calls.length
  const poll = () => act(async () => { await vi.advanceTimersByTimeAsync(2500) })
  const click = (name: string | RegExp) => act(async () => { fireEvent.click(screen.getByRole('button', { name })) })

  /** Back from installing the GitHub App: a full page load, so nothing from the earlier session is left. */
  async function openSeedStep() {
    render(<OnboardingWizard initialName="Test Workspace" />)
    expect(reads()).toBe(0)
    await click('Continue →')
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
  }

  beforeEach(() => {
    vi.useFakeTimers()
    h.finish.mockReset().mockResolvedValue(null)
    h.push.mockReset()
    h.searchParams = 'github_connected=1'
    vi.stubGlobal('fetch', vi.fn(() => reply()))
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('says the knowledge is ready and goes on to try a question without adding anything', async () => {
    replyWith({ state: 'ready' })
    await openSeedStep()
    expect(screen.getByRole('heading', { name: 'Your knowledge is ready' })).toBeInTheDocument()
    expect(button(/Upload file/)).toBeNull()

    await click('Continue →')
    await click('Try a question')
    expect(h.finish).toHaveBeenCalledOnce()
    expect(h.push).toHaveBeenCalledExactlyOnceWith('/ai-chat')
  })

  it('still offers the ways to add a source, and keeps the ready state when none is added', async () => {
    replyWith({ state: 'ready' })
    await openSeedStep()
    await click('Add another source')
    expect(button(/Upload file/)).toBeInTheDocument()
    expect(button(/Crawl a URL/)).toBeInTheDocument()

    await click('Continue without adding more')
    expect(button('Try a question')).toBeInTheDocument()
  })

  it('still goes on to try a question when another source was added to ready knowledge', async () => {
    replyWith({ state: 'ready' })
    h.ingest.mockResolvedValue({ created: 2 })
    await openSeedStep()
    await click('Add another source')
    await click(/Crawl a URL/)
    await act(async () => { fireEvent.click(screen.getByLabelText('Single page')) })
    fireEvent.change(screen.getByPlaceholderText('https://docs.yourproduct.com'), { target: { value: 'https://docs.example.com' } })
    await act(async () => { fireEvent.submit(screen.getByRole('button', { name: 'Import URL' }).closest('form')!) })
    expect(screen.getByRole('heading', { name: 'Your next step' })).toBeInTheDocument()
    expect(button('Try a question')).toBeInTheDocument()
  })

  it('shows an import’s progress, then the ready state once it finishes, and stops asking', async () => {
    replyWith(importing())
    await openSeedStep()
    expect(screen.getByText('Importing from acme/docs')).toBeInTheDocument()
    expect(screen.queryByText('Your knowledge is ready')).toBeNull()

    replyWith(importing(3, 12))
    await poll()
    expect(screen.getByText('Importing from acme/docs (3/12)')).toBeInTheDocument()

    replyWith({ state: 'ready' })
    await poll()
    expect(screen.getByRole('heading', { name: 'Your knowledge is ready' })).toBeInTheDocument()
    const before = reads()
    await poll()
    expect(reads()).toBe(before)
  })

  it('lets the person go on while an import runs, and offers a question once it finishes', async () => {
    replyWith(importing())
    await openSeedStep()
    await click('Continue →')
    expect(button('Check your import')).toBeInTheDocument()

    replyWith({ state: 'ready' })
    await poll()
    expect(button('Check your import')).toBeNull()
    expect(button('Try a question')).toBeInTheDocument()
  })

  it.each([
    [{ state: 'failed', source: 'acme/docs', detail: null }, 'Check your import', /import didn’t finish/],
    [{ state: 'not_usable' }, 'Add an answer source', /Import your docs/],
    [{ state: 'empty' }, 'Add an answer source', /Import your docs/],
  ] as [KnowledgeReadiness, string, RegExp][])('does not say an import is still running on the last step once it is %j', async (state, label, description) => {
    replyWith(importing())
    await openSeedStep()
    await click('Continue →')
    expect(screen.getByText(/running in the background/)).toBeInTheDocument()

    replyWith(state)
    await poll()
    expect(screen.queryByText(/running in the background/)).toBeNull()
    expect(button(label)).toBeInTheDocument()
    expect(screen.getByText(description)).toBeInTheDocument()
  })

  describe('after starting a site import', () => {
    const startImport = async (url: string) => {
      fireEvent.change(screen.getByPlaceholderText('https://docs.yourproduct.com'), { target: { value: url } })
      await act(async () => { fireEvent.submit(screen.getByRole('button', { name: 'Import URL' }).closest('form')!) })
    }

    beforeEach(async () => {
      h.ingest.mockReset().mockResolvedValue({ queued: true })
      replyWith({ state: 'empty' })
      await openSeedStep()
      await click(/Crawl a URL/)
    })

    it('shows the import when the person goes back, and follows it', async () => {
      replyWith({ state: 'importing', source: 'docs.example.com', progress: 2, total: 9 })
      await startImport('https://docs.example.com')
      await click('Back')
      expect(screen.getByText('Importing from docs.example.com (2/9)')).toBeInTheDocument()
      expect(button('Continue →')).toBeInTheDocument()

      replyWith({ state: 'ready' })
      await poll()
      expect(screen.getByRole('heading', { name: 'Your knowledge is ready' })).toBeInTheDocument()
    })

    it('shows the import even while the new check fails', async () => {
      reply = async () => { throw new TypeError('Failed to fetch') }
      await startImport('https://docs.example.com')
      await click('Back')
      expect(screen.getByText('Importing')).toBeInTheDocument()
    })

    it('lets the person go back and import another address', async () => {
      replyWith(importing())
      await startImport('https://docs.example.com')
      expect(screen.getByText('Importing in the background. You can keep going.')).toBeInTheDocument()
      await click('Back')
      await click(/Crawl a URL/)
      await startImport('https://help.example.com')
      expect(h.ingest).toHaveBeenCalledTimes(2)
      expect(screen.getByText('Importing in the background. You can keep going.')).toBeInTheDocument()
    })
  })

  it('does not take the page away from someone who is adding a source when an import finishes', async () => {
    replyWith(importing())
    await openSeedStep()
    await click(/Crawl a URL/)
    replyWith({ state: 'ready' })
    await poll()
    expect(screen.getByPlaceholderText('https://docs.yourproduct.com')).toBeInTheDocument()
  })

  it.each([
    [{ state: 'failed', source: 'acme/docs', detail: 'The knowledge base is full.' }, 'The import from acme/docs didn’t finish', 'The knowledge base is full.'],
    [{ state: 'failed', source: null, detail: null }, 'The import didn’t finish', /See what happened in Knowledge Base/],
    [{ state: 'not_usable' }, 'Nothing here can be used in answers yet', /found no content/],
  ] as [KnowledgeReadiness, string, string | RegExp][])('explains %j and offers both another source and Knowledge Base', async (state, title, detail) => {
    replyWith(state)
    await openSeedStep()
    expect(screen.getByText(title)).toBeInTheDocument()
    expect(screen.getByText(detail)).toBeInTheDocument()
    expect(button(/Upload file/)).toBeInTheDocument()

    // Until setup is saved, /kb sends the person back to the wizard.
    await click('Finish setup and open Knowledge Base')
    expect(h.finish).toHaveBeenCalledOnce()
    expect(h.push).toHaveBeenCalledExactlyOnceWith('/kb')
  })

  it('stays on the step and says so when setup cannot be saved', async () => {
    h.finish.mockResolvedValue({ error: 'Please try saving again.' })
    replyWith({ state: 'not_usable' })
    await openSeedStep()
    await click('Finish setup and open Knowledge Base')
    expect(screen.getByRole('alert')).toHaveTextContent('Please try saving again.')
    expect(h.push).not.toHaveBeenCalled()
  })

  it('leaves the step as it was for an empty workspace', async () => {
    replyWith({ state: 'empty' })
    await openSeedStep()
    expect(screen.getByRole('heading', { name: 'Seed your knowledge base' })).toBeInTheDocument()
    await click(/skip for now.*add content later/i)
    expect(button('Add an answer source')).toBeInTheDocument()
  })

  it.each([
    ['an error', async () => Response.json({ error: 'Internal server error' }, { status: 500 })],
    ['a page that is not JSON', async () => new Response('<html></html>')],
    ['no connection', async () => { throw new TypeError('Failed to fetch') }],
  ])('falls back to the usual step on %s', async (_name, failing) => {
    reply = failing
    await openSeedStep()
    expect(button(/Upload file/)).toBeInTheDocument()
    expect(button(/skip for now.*add content later/i)).toBeInTheDocument()
  })

  it('checks again after a failed first check, on Seed KB and on the last step', async () => {
    const failing = async () => Response.json({ error: 'Internal server error' }, { status: 500 })
    const retry = () => act(async () => { await vi.advanceTimersByTimeAsync(5000) })
    reply = failing
    await openSeedStep()
    replyWith(importing(1, 4))
    await retry()
    expect(screen.getByText('Importing from acme/docs (1/4)')).toBeInTheDocument()

    reply = failing
    await click('Continue →')
    expect(button('Check your import')).toBeInTheDocument()
    replyWith({ state: 'ready' })
    await retry()
    expect(button('Try a question')).toBeInTheDocument()
  })

  it('gives up on a check that hangs and starts a new one', async () => {
    vi.mocked(fetch).mockImplementationOnce((_url, init) => new Promise((_resolve, reject) => {
      init!.signal!.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
    }))
    replyWith({ state: 'ready' })
    await openSeedStep()
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000) })
    expect(screen.getByRole('heading', { name: 'Your knowledge is ready' })).toBeInTheDocument()
    expect(reads()).toBe(2)
  })

  it('stops waiting for a check that never answers, and still takes a later answer', async () => {
    const waiting: ((r: Response) => void)[] = []
    reply = () => new Promise((resolve) => { waiting.push(resolve) })
    await openSeedStep()
    expect(screen.getByText('Checking your knowledge base…')).toBeInTheDocument()

    await act(async () => { await vi.advanceTimersByTimeAsync(5000) })
    expect(button(/Upload file/)).toBeInTheDocument()
    expect(button(/skip for now.*add content later/i)).toBeInTheDocument()

    await act(async () => { waiting[0](Response.json({ state: 'ready' })) })
    expect(screen.getByRole('heading', { name: 'Your knowledge is ready' })).toBeInTheDocument()
  })

  it('shows that it is checking instead of asking for a file it may not need', async () => {
    let answer!: (r: Response) => void
    reply = () => new Promise((resolve) => { answer = resolve })
    await openSeedStep()
    expect(screen.getByText('Checking your knowledge base…')).toBeInTheDocument()
    expect(button(/Upload file/)).toBeNull()
    await act(async () => { answer(Response.json({ state: 'ready' })) })
    expect(screen.getByRole('heading', { name: 'Your knowledge is ready' })).toBeInTheDocument()
  })
})
