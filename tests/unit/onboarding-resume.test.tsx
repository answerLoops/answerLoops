// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NO_SETUP_CHANNELS, connectErrorMessage, parseSetupStep, type SetupChannels } from '@/lib/onboarding/setup-state'

const h = vi.hoisted(() => ({
  repos: vi.fn(), integration: vi.fn(), guilds: vi.fn(),
  saveSlack: vi.fn(), saveDiscord: vi.fn(),
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(window.location.search),
}))
vi.mock('@/lib/actions/onboarding', () => ({
  updateWorkspaceNameAction: vi.fn(async () => null),
  completeOnboardingAction: vi.fn(async () => null),
}))
vi.mock('@/lib/actions/integrations', () => ({
  saveDiscordIntegrationAction: vi.fn(),
  saveDiscordGuildChannelsAction: h.saveDiscord,
  saveSlackChannelsAction: h.saveSlack,
}))
vi.mock('@/lib/actions/ingest-url', () => ({ ingestUrlAction: vi.fn() }))
vi.mock('@/lib/actions/widget', () => ({ getWidgetTokenAction: vi.fn(async () => ({ token: 't' })) }))
vi.mock('@/lib/db/queries/github', () => ({ getRepos: h.repos }))
vi.mock('@/lib/db/queries/integrations', async () => ({
  getIntegration: h.integration,
  parseChannelIds: (i: { channel_ids: string | null }) => JSON.parse(i.channel_ids ?? '[]'),
}))
vi.mock('@/lib/db/queries/discord-guilds', () => ({
  listDiscordGuilds: h.guilds,
  parseDiscordGuildChannelIds: (g: { channel_ids: string | null }) => JSON.parse(g.channel_ids ?? '[]'),
}))

import OnboardingWizard from '@/app/onboarding/wizard'
import { getSetupChannels } from '@/lib/onboarding/setup-channels'

const button = (name: string | RegExp) => screen.queryByRole('button', { name })
const click = (name: string | RegExp) => act(async () => { fireEvent.click(screen.getByRole('button', { name })) })
const wizard = (saved: Partial<SetupChannels>) => <OnboardingWizard initialName="Test Workspace" savedChannels={{ ...NO_SETUP_CHANNELS, ...saved }} />
let page: ReturnType<typeof render>
const open = async (query: string, saved: Partial<SetupChannels> = {}) => {
  cleanup()
  window.history.replaceState(null, '', `/onboarding${query}`)
  await act(async () => { page = render(wizard(saved)) })
}
/** What an action's refresh() does: new data from the server, same wizard. */
const newData = (saved: Partial<SetupChannels>) => act(async () => { page.rerender(wizard(saved)) })
/** Loads the page again at whatever address the wizard left behind. */
const refresh = (saved: Partial<SetupChannels> = {}) => open(window.location.search, saved)

describe('onboarding after a refresh', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) =>
      Response.json(url.startsWith('/api/kb/readiness') ? { state: 'empty' } : url.startsWith('/api/slack') ? [{ id: 'C1', name: 'help' }] : { channels: [{ id: '7', name: 'support' }] })))
  })
  afterEach(() => { cleanup(); vi.unstubAllGlobals() })

  it('stays on GitHub’s step, with GitHub shown as connected', async () => {
    await open('?github_connected=1')
    expect(screen.getByText(/GitHub connected/)).toBeInTheDocument()
    expect(window.location.search).toBe('?step=connect')

    await refresh({ github: 'connected' })
    expect(screen.getByRole('heading', { name: 'Connect your community' })).toBeInTheDocument()
    expect(button(/^Connected GitHub$/)).toBeInTheDocument()
    expect(button(/skip for now.*connect later/i)).toBeNull()
    await click(/^Connected GitHub$/)
    expect(screen.getByText(/GitHub connected/)).toBeInTheDocument()
    expect(button('Connect GitHub')).toBeNull()
  })

  it('comes back to Seed KB and to the last step, remembering the connected channel', async () => {
    await open('?step=connect', { github: 'connected' })
    await click('Continue →')
    expect(window.location.search).toBe('?step=seed')
    await refresh({ github: 'connected' })
    expect(screen.getByRole('heading', { name: 'Seed your knowledge base' })).toBeInTheDocument()

    await click(/skip for now.*add content later/i)
    await refresh({ github: 'connected' })
    expect(screen.getByRole('heading', { name: 'Your next step' })).toBeInTheDocument()
    expect(button('Add an answer source')).toBeInTheDocument()
  })

  it('remembers that AI Chat was the channel chosen', async () => {
    await open('?step=connect')
    await click('AI Chat')
    await click('Continue →')
    await click(/skip for now.*add content later/i)
    expect(window.location.search).toBe('?step=done&channel=widget')
    await refresh()
    expect(button('Add an answer source')).toBeInTheDocument()
    expect(button('Connect a channel')).toBeNull()
  })

  it('goes back to the Slack and Discord pickers when no channels were chosen yet', async () => {
    await open('?slack_connected=1&slack_team=Acme')
    await refresh({ slack: 'needs_channels' })
    await click(/^Pick channels Slack$/)
    expect(await screen.findByRole('checkbox', { name: '# help' })).toBeInTheDocument()

    await open('?discord_connected=1&guild_id=42')
    await refresh({ discord: 'needs_channels', discordGuildId: '42' })
    await click(/^Pick channels Discord$/)
    expect(await screen.findByRole('checkbox', { name: '# support' })).toBeInTheDocument()
    expect(fetch).toHaveBeenLastCalledWith('/api/discord/guilds?guild_id=42')
  })

  it.each([
    ['right after installing Slack', '?slack_connected=1&slack_team=Acme', false],
    ['from the Slack card after a refresh', '?step=connect', true],
  ])('keeps the warning about a Slack channel the bot can’t join until the person moves on, %s', async (_when, query, card) => {
    h.saveSlack.mockResolvedValue({ warning: 'answerLoops could not join 1 of 1 channels.' })
    await open(query, { slack: 'needs_channels' })
    if (card) await click(/^Pick channels Slack$/)
    await act(async () => { fireEvent.click(await screen.findByRole('checkbox', { name: '# help' })) })
    await click('Connect 1 channel')
    await newData({ slack: 'connected' })
    expect(screen.getByRole('status')).toHaveTextContent('answerLoops could not join 1 of 1 channels.')
    expect(screen.getByRole('checkbox', { name: '# help' })).toBeChecked()

    await click('Continue')
    expect(screen.getByRole('heading', { name: 'Seed your knowledge base' })).toBeInTheDocument()
  })

  it.each([
    ['before connecting Slack', {}, 'Slack', /^Skip — I.ll connect Slack/],
    ['at the channel picker', { slack: 'needs_channels' }, /^Pick channels Slack$/, /^Skip — I.ll pick channels later/],
  ] as const)('keeps GitHub as the connected channel when Slack is skipped %s', async (_where, slack, card, skip) => {
    await open('?step=connect', { github: 'connected', ...slack })
    await click(typeof card === 'string' ? /Slack$/ : card)
    await click(skip)
    await click(/skip for now.*add content later/i)
    expect(button('Add an answer source')).toBeInTheDocument()
    expect(button('Connect a channel')).toBeNull()
  })

  it.each([['Slack', { slack: 'connected' }], ['Discord', { discord: 'connected' }]] as const)('does not offer to replace the channels already saved for %s', async (name, saved) => {
    await open('?step=connect', saved)
    await click(new RegExp(`^Connected ${name}$`))
    expect(screen.getByText(new RegExp(`^${name} is connected`))).toBeInTheDocument()
    expect(screen.queryByRole('checkbox')).toBeNull()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('keeps the saved Slack channels when Slack is installed again', async () => {
    await open('?slack_connected=1&slack_team=Acme', { slack: 'connected' })
    expect(screen.getByText(/^Slack is connected/)).toBeInTheDocument()
    expect(screen.queryByRole('checkbox')).toBeNull()
  })

  it.each([
    ['github_error=installation_failed', 'GitHub wasn’t connected. Try again, or connect it later in Integrations.'],
    ['github_error=repo_already_connected', 'Those repositories are already connected to another workspace.'],
    ['slack_error=access_denied', 'Slack wasn’t connected. Try again, or connect it later in Integrations.'],
    ['discord_error=guild_already_connected', 'That Discord server is already connected to another workspace.'],
  ])('says on the Connect step that %s', async (query, message) => {
    await open(`?${query}`)
    expect(screen.getByRole('alert')).toHaveTextContent(message)
    expect(button(/GitHub/)).toBeInTheDocument()
    expect(window.location.search).toBe('?step=connect')
    await refresh()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('starts at the name on a first visit and leaves the address alone', async () => {
    await open('')
    expect(screen.getByDisplayValue('Test Workspace')).toBeInTheDocument()
    expect(window.location.search).toBe('')
  })
})

describe('parseSetupStep and connectErrorMessage', () => {
  it.each([[null, 'name'], ['', 'name'], ['name', 'name'], ['admin', 'name'], ['connect', 'connect'], ['seed', 'seed'], ['done', 'done']])('reads %j as %s', (value, step) => {
    expect(parseSetupStep(value)).toBe(step)
  })
  it('has nothing to say when nothing failed', () => {
    expect(connectErrorMessage(new URLSearchParams('github_connected=1'))).toBeNull()
  })
})

describe('getSetupChannels', () => {
  const read = (over: { repos?: unknown[]; slack?: unknown; discord?: unknown; guilds?: unknown[] }) => {
    h.repos.mockResolvedValue(over.repos ?? [])
    h.integration.mockImplementation(async (_org: number, platform: string) => (platform === 'slack' ? over.slack : over.discord) ?? null)
    h.guilds.mockResolvedValue(over.guilds ?? [])
    return getSetupChannels(7)
  }

  it('is empty for a new workspace and asks only about that workspace', async () => {
    expect(await read({})).toEqual(NO_SETUP_CHANNELS)
    expect(h.repos).toHaveBeenLastCalledWith(7)
    expect(h.guilds).toHaveBeenLastCalledWith(7)
    expect(h.integration.mock.calls.every(([org]) => org === 7)).toBe(true)
  })

  it('tells a connection without channels from one that receives', async () => {
    expect(await read({ repos: [{}], slack: { enabled: 1, channel_ids: null }, guilds: [{ enabled: 1, guild_id: '42', channel_ids: '[]' }] }))
      .toEqual({ github: 'connected', slack: 'needs_channels', discord: 'needs_channels', discordGuildId: '42' })
    expect(await read({ slack: { enabled: 1, channel_ids: '["C1"]' }, guilds: [{ enabled: 1, guild_id: '42', channel_ids: '["7"]' }] }))
      .toEqual({ github: null, slack: 'connected', discord: 'connected', discordGuildId: null })
  })

  it('counts a bot set up by hand, and nothing that was switched off', async () => {
    expect(await read({ discord: { enabled: 1, channel_ids: '["7"]' } })).toMatchObject({ discord: 'connected' })
    // The 1-click install keeps a row for its secret before any server is added.
    expect(await read({ discord: { enabled: 1, channel_ids: null } })).toMatchObject({ discord: null })
    expect(await read({ slack: { enabled: 0, channel_ids: '["C1"]' }, guilds: [{ enabled: 0, guild_id: '42', channel_ids: '["7"]' }] })).toEqual(NO_SETUP_CHANNELS)
  })
})
