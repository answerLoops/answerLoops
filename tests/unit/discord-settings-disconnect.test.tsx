// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useSearchParams } from 'next/navigation'
import { DiscordIntegrationCard } from '@/components/settings/discord'
import {
  deleteDiscordIntegrationAction,
  getCurrentDeploymentMode,
  removeDiscordGuildAction,
} from '@/lib/actions/integrations'

// Disconnecting the manual setup also removes the servers connected under it on
// the server side. These tests pin that the card re-reads the connected-server
// list after a successful disconnect, so those server cards go away, and that a
// failed disconnect leaves the list as it was.

vi.mock('next/navigation', () => ({
  useSearchParams: vi.fn(),
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn() }),
}))

vi.mock('@/lib/actions/integrations', () => ({
  saveDiscordIntegrationAction: vi.fn(async () => ({})),
  deleteDiscordIntegrationAction: vi.fn(async () => ({})),
  saveDiscordGuildChannelsAction: vi.fn(async () => ({})),
  removeDiscordGuildAction: vi.fn(async () => ({})),
  updateDiscordAutoDeflectAction: vi.fn(),
  getCurrentDeploymentMode: vi.fn(async () => 'self-hosted'),
}))

const GUILDS_URL = '/api/discord/guilds/connected'

const guild = {
  id: 1, guild_id: '123456789012345678', guild_name: 'Support Server', channel_ids: ['c1'], escalation_role_id: null, enabled: 1,
}

const manualSetup = {
  id: 1, platform: 'discord', channel_ids: ['111'], connected_guild_id: null, escalation_role_id: null,
  confidence_threshold: 0.8, auto_deflect_enabled: 0, enabled: 1, bot_token_last4: '<bot-token>', has_bot_token: true,
}

// What the connected-servers endpoint currently returns. A successful
// disconnect clears it, standing in for the server-side removal.
let serverGuilds: unknown[] = []

function stubFetch() {
  const fetchMock = vi.fn((url: string) => {
    const body = url.startsWith('/api/integrations') ? [manualSetup]
      : url.startsWith(GUILDS_URL) ? serverGuilds
      : []
    return Promise.resolve({ ok: true, json: async () => body })
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

function guildFetchCount(fetchMock: ReturnType<typeof stubFetch>) {
  return fetchMock.mock.calls.filter(([url]) => String(url).startsWith(GUILDS_URL)).length
}

async function renderConnectedCard() {
  render(<DiscordIntegrationCard />)
  await waitFor(() => expect(screen.queryByText('Loading…')).toBeNull())
  // Wait for the deployment mode to settle so the button carries its final label.
  return screen.findByRole('button', { name: 'Disconnect' })
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(getCurrentDeploymentMode).mockResolvedValue('self-hosted')
  vi.mocked(useSearchParams).mockReturnValue(new URLSearchParams('tab=discord') as unknown as ReturnType<typeof useSearchParams>)
  serverGuilds = [guild]
})

describe('disconnecting the manual setup', () => {
  it('re-reads the connected servers and drops their cards on success', async () => {
    vi.mocked(deleteDiscordIntegrationAction).mockImplementationOnce(async () => {
      serverGuilds = []
      return {}
    })
    const fetchMock = stubFetch()
    const user = userEvent.setup()

    const disconnect = await renderConnectedCard()
    expect(screen.getByText('Support Server')).toBeTruthy()
    expect(guildFetchCount(fetchMock)).toBe(1)

    await user.click(disconnect)

    await waitFor(() => expect(deleteDiscordIntegrationAction).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(guildFetchCount(fetchMock)).toBe(2))
    await waitFor(() => expect(screen.queryByText('Support Server')).toBeNull())
    expect(screen.getByText('Not connected')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Disconnect' })).toBeNull()
    // The servers go away through the re-read, not through per-server removal.
    expect(removeDiscordGuildAction).not.toHaveBeenCalled()
  })

  it('keeps the server cards and shows the error when the disconnect fails', async () => {
    vi.mocked(deleteDiscordIntegrationAction).mockResolvedValueOnce({ error: 'Could not disconnect Discord' })
    const fetchMock = stubFetch()
    const user = userEvent.setup()

    const disconnect = await renderConnectedCard()
    await user.click(disconnect)

    expect(await screen.findByText('Could not disconnect Discord')).toBeTruthy()
    expect(deleteDiscordIntegrationAction).toHaveBeenCalledTimes(1)
    expect(guildFetchCount(fetchMock)).toBe(1)
    expect(screen.getByText('Support Server')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Disconnect' })).toBeTruthy()
  })
})
