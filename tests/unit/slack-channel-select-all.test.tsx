// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { SlackIntegrationCard } from '@/components/settings/slack'
import { saveSlackChannelsAction } from '@/lib/actions/integrations'

// Settings → Slack: orgs monitoring most or all of their channels can tick
// every listed channel at once, and clear them again, instead of clicking each
// checkbox. Both buttons act only on the listed channels: a saved ID the list
// doesn't show (a private channel, say) has no checkbox, so it must survive.

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn() }),
}))

vi.mock('@/lib/actions/integrations', () => ({
  saveSlackChannelsAction: vi.fn(),
  deleteSlackIntegrationAction: vi.fn(),
  getCurrentDeploymentMode: vi.fn(async () => 'cloud'),
}))

const CHANNELS = [
  { id: 'C1', name: 'general' },
  { id: 'C2', name: 'support' },
  { id: 'C3', name: 'billing' },
]

function slackRow(channelIds: string[]) {
  return {
    id: 1,
    platform: 'slack',
    team_id: 'T1',
    channel_ids: channelIds,
    escalation_role_id: null,
    confidence_threshold: 0.8,
    auto_deflect_enabled: 0,
    enabled: 1,
    bot_token_last4: null,
  }
}

const mockFetch = vi.fn()
vi.stubGlobal('fetch', mockFetch)

function serve(savedChannelIds: string[], channels = CHANNELS) {
  mockFetch.mockImplementation(async (url: string) => {
    if (url === '/api/integrations') return { ok: true, json: async () => [slackRow(savedChannelIds)] }
    if (url === '/api/slack/channels') return { ok: true, json: async () => channels }
    throw new Error(`unexpected fetch ${url}`)
  })
}

async function openPicker(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: /edit channels/i }))
  await screen.findByRole('checkbox', { name: /^#general\b/ })
}

function channelBox(name: string) {
  // Each row's label reads "#name ID".
  return screen.getByRole('checkbox', { name: new RegExp(`^#${name}\\b`) }) as HTMLInputElement
}

async function saveAndGetChannelIds(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: /save channels/i }))
  await waitFor(() => expect(saveSlackChannelsAction).toHaveBeenCalled())
  const fd = vi.mocked(saveSlackChannelsAction).mock.calls.at(-1)?.[1] as FormData
  return String(fd.get('channelIds')).split(',').filter(Boolean).sort()
}

describe('Slack channel picker: select all / clear all', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockFetch.mockReset()
    vi.mocked(saveSlackChannelsAction).mockResolvedValue({})
  })

  it('"Select all" ticks every listed channel and saves all of them', async () => {
    serve([])
    const user = userEvent.setup()
    render(<SlackIntegrationCard />)
    await openPicker(user)

    expect(screen.getByText('0 of 3 selected')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Select all channels' }))

    for (const ch of CHANNELS) expect(channelBox(ch.name).checked).toBe(true)
    expect(screen.getByText('3 of 3 selected')).toBeInTheDocument()
    expect(await saveAndGetChannelIds(user)).toEqual(['C1', 'C2', 'C3'])
  })

  it('offers "Select all" while only some channels are ticked', async () => {
    serve(['C1'])
    const user = userEvent.setup()
    render(<SlackIntegrationCard />)
    await openPicker(user)

    await user.click(channelBox('support'))
    expect(screen.getByText('2 of 3 selected')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Select all channels' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Clear all channels' })).toBeNull()
  })

  it('switches to "Clear all" once every channel is ticked by hand, and clearing unticks them all', async () => {
    serve(['C1', 'C2'])
    const user = userEvent.setup()
    render(<SlackIntegrationCard />)
    await openPicker(user)

    await user.click(channelBox('billing'))
    await user.click(screen.getByRole('button', { name: 'Clear all channels' }))

    for (const ch of CHANNELS) expect(channelBox(ch.name).checked).toBe(false)
    expect(screen.getByText('0 of 3 selected')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Select all channels' })).toBeInTheDocument()
  })

  it('does not submit the form when the toggle is clicked', async () => {
    serve([])
    const user = userEvent.setup()
    render(<SlackIntegrationCard />)
    await openPicker(user)

    await user.click(screen.getByRole('button', { name: 'Select all channels' }))
    await user.click(screen.getByRole('button', { name: 'Clear all channels' }))

    expect(saveSlackChannelsAction).not.toHaveBeenCalled()
  })

  it('counts only listed channels, so a saved channel missing from the list does not read as "all selected"', async () => {
    // C9 is saved but the list doesn't show it (a private channel, say).
    serve(['C1', 'C2', 'C9'])
    const user = userEvent.setup()
    render(<SlackIntegrationCard />)
    await openPicker(user)

    expect(channelBox('billing').checked).toBe(false)
    expect(screen.getByText('2 of 3 selected')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Select all channels' })).toBeInTheDocument()
  })

  it('"Select all" keeps a saved channel the list does not show', async () => {
    serve(['C9'])
    const user = userEvent.setup()
    render(<SlackIntegrationCard />)
    await openPicker(user)

    await user.click(screen.getByRole('button', { name: 'Select all channels' }))
    expect(await saveAndGetChannelIds(user)).toEqual(['C1', 'C2', 'C3', 'C9'])
  })

  it('"Clear all" keeps a saved channel the list does not show', async () => {
    // The admin clears everything, ticks two channels again and saves: the
    // unlisted C9 has no checkbox, so it must still be monitored.
    serve(['C1', 'C2', 'C3', 'C9'])
    const user = userEvent.setup()
    render(<SlackIntegrationCard />)
    await openPicker(user)

    await user.click(screen.getByRole('button', { name: 'Clear all channels' }))
    for (const ch of CHANNELS) expect(channelBox(ch.name).checked).toBe(false)

    await user.click(channelBox('general'))
    await user.click(channelBox('support'))
    expect(await saveAndGetChannelIds(user)).toEqual(['C1', 'C2', 'C9'])
  })

  it('shows no toggle when the channel list could not be loaded', async () => {
    serve(['C1'], [])
    const user = userEvent.setup()
    render(<SlackIntegrationCard />)
    await user.click(await screen.findByRole('button', { name: /edit channels/i }))

    await screen.findByText(/could not load channel list/i)
    expect(screen.queryByRole('button', { name: /select all/i })).toBeNull()
  })
})
