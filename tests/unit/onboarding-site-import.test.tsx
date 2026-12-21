// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

const h = vi.hoisted(() => ({ ingestUrlAction: vi.fn() }))

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}))
vi.mock('@/lib/actions/onboarding', () => ({
  updateWorkspaceNameAction: vi.fn(),
  completeOnboardingAction: vi.fn(),
}))
vi.mock('@/lib/actions/integrations', () => ({
  saveDiscordIntegrationAction: vi.fn(),
  saveDiscordGuildChannelsAction: vi.fn(),
  saveSlackChannelsAction: vi.fn(),
}))
vi.mock('@/lib/actions/ingest-url', () => ({ ingestUrlAction: h.ingestUrlAction }))
vi.mock('@/lib/actions/widget', () => ({ getWidgetTokenAction: vi.fn() }))

import { SeedStep } from '@/app/onboarding/wizard'

async function openUrlStep() {
  await userEvent.click(screen.getByRole('button', { name: /Crawl a URL/ }))
}

async function submit(url = 'https://docs.example.com') {
  await userEvent.type(screen.getByPlaceholderText('https://docs.yourproduct.com'), url)
  fireEvent.submit(screen.getByRole('button', { name: 'Import URL' }).closest('form')!)
}

describe('onboarding: importing a website', () => {
  beforeEach(() => h.ingestUrlAction.mockReset())
  afterEach(cleanup)

  it('offers the whole site by default and explains that it runs in the background', async () => {
    render(<SeedStep onDone={vi.fn()} />)
    await openUrlStep()
    expect(screen.getByLabelText('Entire site')).toBeChecked()
    expect(screen.getByText('Imports every page under this address. It runs in the background, so you can keep going.')).toBeInTheDocument()
    await userEvent.click(screen.getByLabelText('Single page'))
    expect(screen.queryByText(/runs in the background/)).toBeNull()
    expect(screen.getByText("Paste a public docs page. We'll read and embed its content.")).toBeInTheDocument()
    await userEvent.click(screen.getByLabelText('Entire site'))
    expect(screen.getByText(/runs in the background/)).toBeInTheDocument()
  })

  it('sends the chosen mode with the address', async () => {
    h.ingestUrlAction.mockResolvedValue({ queued: true, jobId: 1, siteId: 1 })
    render(<SeedStep onDone={vi.fn()} />)
    await openUrlStep()
    await submit()
    expect(h.ingestUrlAction).toHaveBeenCalledTimes(1)
    const form = h.ingestUrlAction.mock.calls[0][1] as FormData
    expect(form.get('mode')).toBe('site')
    expect(form.get('url')).toBe('https://docs.example.com')
  })

  it('says the import runs in the background and does not move on until the person continues', async () => {
    const onDone = vi.fn()
    h.ingestUrlAction.mockResolvedValue({ queued: true, jobId: 1, siteId: 1 })
    render(<SeedStep onDone={onDone} />)
    await openUrlStep()
    await submit()
    expect(await screen.findByText('Importing in the background. You can keep going.')).toBeInTheDocument()
    expect(onDone).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Continue →' }))
    expect(onDone).toHaveBeenCalledTimes(1)
  })

  it('shows a short starting message while queueing, then offers Continue in place of Import URL', async () => {
    const onDone = vi.fn()
    let finish: (value: unknown) => void = () => {}
    h.ingestUrlAction.mockReturnValue(new Promise((resolve) => { finish = resolve }))
    render(<SeedStep onDone={onDone} />)
    await openUrlStep()
    await submit()
    expect(await screen.findByText('Starting the import…')).toBeInTheDocument()
    expect(screen.queryByText(/up to 60 s/)).toBeNull()
    await act(async () => { finish({ queued: true, jobId: 1, siteId: 1 }) })
    expect(screen.queryByText('Starting the import…')).toBeNull()
    expect(screen.getByText('Importing in the background. You can keep going.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Continue →' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Import URL' })).toBeNull()
    expect(onDone).not.toHaveBeenCalled()
  })

  it('shows the longer reading message for a single page and sends mode=page', async () => {
    let finish: (value: unknown) => void = () => {}
    h.ingestUrlAction.mockReturnValue(new Promise((resolve) => { finish = resolve }))
    render(<SeedStep onDone={vi.fn()} />)
    await openUrlStep()
    await userEvent.click(screen.getByLabelText('Single page'))
    await submit()
    expect(await screen.findByText('Reading and embedding — this can take up to 60 s…')).toBeInTheDocument()
    expect(screen.queryByText('Starting the import…')).toBeNull()
    expect((h.ingestUrlAction.mock.calls[0][1] as FormData).get('mode')).toBe('page')
    await act(async () => { finish({ created: 1 }) })
  })

  it('moves on at once after a single page import and shows an error without moving on', async () => {
    const onDone = vi.fn()
    h.ingestUrlAction.mockResolvedValueOnce({ created: 3 })
    render(<SeedStep onDone={onDone} />)
    await openUrlStep()
    await userEvent.click(screen.getByLabelText('Single page'))
    await submit()
    await screen.findByText('3 articles added.')
    expect(onDone).toHaveBeenCalledTimes(1)

    onDone.mockClear()
    h.ingestUrlAction.mockResolvedValueOnce({ error: 'Website import is not configured.' })
    await userEvent.clear(screen.getByPlaceholderText('https://docs.yourproduct.com'))
    await submit('https://other.example.com')
    expect(await screen.findByText('Website import is not configured.')).toBeInTheDocument()
    expect(onDone).not.toHaveBeenCalled()
  })
})
