// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

const h = vi.hoisted(() => ({ save: vi.fn() }))

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}))
vi.mock('@/lib/actions/onboarding', () => ({ updateWorkspaceNameAction: vi.fn(), completeOnboardingAction: vi.fn() }))
vi.mock('@/lib/actions/integrations', () => ({
  saveDiscordIntegrationAction: vi.fn(),
  saveDiscordGuildChannelsAction: vi.fn(),
  saveSlackChannelsAction: h.save,
}))
vi.mock('@/lib/actions/ingest-url', () => ({ ingestUrlAction: vi.fn() }))
vi.mock('@/lib/actions/widget', () => ({ getWidgetTokenAction: vi.fn() }))

import { SlackFlow } from '@/app/onboarding/wizard'

const WARNING = 'The bot is in 1 of 2 selected channels. Slack limits how fast a bot can join, so 1 still has to wait.'

describe('onboarding: channels the bot could not join', () => {
  const onDone = vi.fn()
  const onSkip = vi.fn()

  beforeEach(async () => {
    vi.clearAllMocks()
    vi.stubGlobal('fetch', vi.fn(async () => Response.json([{ id: 'C1', name: 'help' }, { id: 'C2', name: 'bugs' }])))
    render(<SlackFlow slackConnected onDone={onDone} onSkip={onSkip} onBack={vi.fn()} />)
    await userEvent.click(await screen.findByLabelText('# help'))
    await userEvent.click(screen.getByLabelText('# bugs'))
  })
  afterEach(() => { cleanup(); vi.unstubAllGlobals() })

  it('shows the warning and waits for the person instead of moving on', async () => {
    h.save.mockResolvedValue({ warning: WARNING })
    await userEvent.click(screen.getByRole('button', { name: 'Connect 2 channels' }))
    expect(await screen.findByText(WARNING)).toBeInTheDocument()
    expect(onDone).not.toHaveBeenCalled()

    // The channels are saved, so going on is not the same as skipping Slack.
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }))
    expect(onDone).toHaveBeenCalledTimes(1)
    expect(onSkip).not.toHaveBeenCalled()
  })

  it('moves on when a second save clears the warning', async () => {
    h.save.mockResolvedValueOnce({ warning: WARNING }).mockResolvedValueOnce(null)
    await userEvent.click(screen.getByRole('button', { name: 'Connect 2 channels' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Save again' }))
    expect(h.save).toHaveBeenCalledTimes(2)
    expect(h.save.mock.calls[1][1].get('channelIds')).toBe('C1,C2')
    expect(onDone).toHaveBeenCalledTimes(1)
  })
})
