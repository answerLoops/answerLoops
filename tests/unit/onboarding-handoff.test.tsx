// @vitest-environment happy-dom
import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type FinishResult = { error?: string } | null

const h = vi.hoisted(() => ({
  finish: vi.fn<() => Promise<FinishResult>>(),
  push: vi.fn(),
  searchParams: '',
  saveDiscordChannels: vi.fn<() => Promise<FinishResult>>(),
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: h.push }),
  useSearchParams: () => new URLSearchParams(h.searchParams),
}))
vi.mock('@/lib/actions/onboarding', () => ({
  updateWorkspaceNameAction: vi.fn(),
  completeOnboardingAction: h.finish,
}))
vi.mock('@/lib/actions/integrations', () => ({
  saveDiscordIntegrationAction: vi.fn(),
  saveDiscordGuildChannelsAction: h.saveDiscordChannels,
  saveSlackChannelsAction: vi.fn(),
}))
vi.mock('@/lib/actions/ingest-url', () => ({ ingestUrlAction: vi.fn() }))
vi.mock('@/lib/actions/widget', () => ({ getWidgetTokenAction: vi.fn() }))

import OnboardingWizard, { DoneStep } from '@/app/onboarding/wizard'

describe('onboarding handoff', () => {
  beforeEach(() => {
    h.finish.mockReset().mockResolvedValue(null)
    h.push.mockReset()
    h.searchParams = ''
    h.saveDiscordChannels.mockReset().mockResolvedValue(null)
  })

  afterEach(() => vi.unstubAllGlobals())

  it.each([
    [null, null, 'Connect a channel', '/integrations'],
    ['support', null, 'Add an answer source', '/kb'],
    ['support', 'importing', 'Check your import', '/kb'],
    ['widget', 'added', 'Preview AI Chat', '/ai-chat'],
    ['support', 'added', 'Open Tickets', '/tickets'],
  ] as const)('offers the right destination for channel %s and knowledge %s', async (channel, knowledge, action, destination) => {
    const user = userEvent.setup()
    render(<DoneStep channel={channel} knowledge={knowledge} />)

    await user.click(screen.getByRole('button', { name: action }))

    expect(h.finish).toHaveBeenCalledTimes(1)
    expect(h.push).toHaveBeenCalledExactlyOnceWith(destination)
  })

  it('requires a channel selection after Discord OAuth and uses it in the handoff', async () => {
    const user = userEvent.setup()
    h.searchParams = 'discord_connected=1&guild_id=42'
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
      Response.json({ channels: [{ id: '7', name: 'Support' }] })
    ))
    render(<OnboardingWizard initialName="Test Workspace" />)

    const channel = await screen.findByRole('checkbox', { name: '# Support' })
    expect(screen.queryByRole('heading', { name: 'Seed your knowledge base' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Connect Discord' })).toBeDisabled()

    await user.click(channel)
    await user.click(screen.getByRole('button', { name: 'Connect 1 channel' }))
    await user.click(await screen.findByRole('button', { name: /skip for now.*add content later/i }))

    expect(h.saveDiscordChannels).toHaveBeenCalledOnce()
    expect(screen.getByRole('button', { name: 'Add an answer source' })).toBeInTheDocument()
  })

  it('waits for onboarding to save before leaving for the dashboard', async () => {
    const user = userEvent.setup()
    let finish!: (result: FinishResult) => void
    h.finish.mockReturnValue(new Promise((resolve) => { finish = resolve }))
    render(<DoneStep channel={null} knowledge={null} />)

    await user.click(screen.getByRole('button', { name: 'Go to dashboard' }))
    expect(h.finish).toHaveBeenCalledTimes(1)
    expect(h.push).not.toHaveBeenCalled()
    expect(screen.getAllByRole('button').every((button) => (button as HTMLButtonElement).disabled)).toBe(true)

    await act(async () => { finish(null) })
    expect(h.push).toHaveBeenCalledExactlyOnceWith('/dashboard')
  })

  it('shows the save error, stays on the handoff, and allows retrying', async () => {
    const user = userEvent.setup()
    h.finish.mockResolvedValueOnce({ error: 'Please try saving again.' })
    render(<DoneStep channel="widget" knowledge="added" />)

    await user.click(screen.getByRole('button', { name: 'Preview AI Chat' }))
    expect(await screen.findByText('Please try saving again.')).toBeInTheDocument()
    expect(h.push).not.toHaveBeenCalled()

    const retry = screen.getByRole('button', { name: 'Preview AI Chat' })
    expect(retry).toBeEnabled()
    await user.click(retry)
    expect(h.finish).toHaveBeenCalledTimes(2)
    expect(h.push).toHaveBeenCalledExactlyOnceWith('/ai-chat')
  })
})
