/** Where setup stands, as the wizard picks it up again after a refresh. Plain data, shared by the page and the wizard. */

export type SetupChannelState = 'connected' | 'needs_channels' | null

export interface SetupChannels {
  github: SetupChannelState
  slack: SetupChannelState
  discord: SetupChannelState
  /** The Discord server still waiting for its channels. */
  discordGuildId: string | null
}

export const NO_SETUP_CHANNELS: SetupChannels = { github: null, slack: null, discord: null, discordGuildId: null }

export type SetupStep = 'name' | 'connect' | 'seed' | 'done'

/** The step kept in the address (`?step=seed`). Anything unknown starts at the beginning. */
export function parseSetupStep(value: string | null): SetupStep {
  return value === 'connect' || value === 'seed' || value === 'done' ? value : 'name'
}

const PROVIDERS = [['github_error', 'GitHub'], ['slack_error', 'Slack'], ['discord_error', 'Discord']] as const

/** What to say when a provider sent the person back without connecting. Null when nothing failed. */
export function connectErrorMessage(params: { get(name: string): string | null }): string | null {
  const failed = PROVIDERS.find(([param]) => params.get(param))
  if (!failed) return null
  const [param, name] = failed
  const code = params.get(param)
  if (code === 'repo_already_connected') return 'Those repositories are already connected to another workspace.'
  if (code === 'guild_already_connected') return 'That Discord server is already connected to another workspace.'
  return `${name} wasn’t connected. Try again, or connect it later in Integrations.`
}
