import { getRepos } from '@/lib/db/queries/github'
import { getIntegration, parseChannelIds } from '@/lib/db/queries/integrations'
import { listDiscordGuilds, parseDiscordGuildChannelIds } from '@/lib/db/queries/discord-guilds'
import type { SetupChannels } from './setup-state'

/**
 * The channels a workspace has connected, as setup shows them. Slack and
 * Discord receive nothing until at least one channel is picked, so a
 * connection without any still needs that step.
 */
export async function getSetupChannels(orgId: number): Promise<SetupChannels> {
  const [repos, slack, discord, allGuilds] = await Promise.all([
    getRepos(orgId),
    getIntegration(orgId, 'slack'),
    getIntegration(orgId, 'discord'),
    listDiscordGuilds(orgId),
  ])
  const guilds = allGuilds.filter((g) => g.enabled === 1)
  // A bot set up by hand keeps its channels on the integration, one added with
  // the 1-click install keeps them per server.
  const discordHasChannels =
    guilds.some((g) => parseDiscordGuildChannelIds(g).length > 0)
    || (discord?.enabled === 1 && parseChannelIds(discord).length > 0)
  return {
    github: repos.length > 0 ? 'connected' : null,
    slack: slack?.enabled === 1 ? (parseChannelIds(slack).length > 0 ? 'connected' : 'needs_channels') : null,
    discord: discordHasChannels ? 'connected' : guilds.length > 0 ? 'needs_channels' : null,
    discordGuildId: discordHasChannels ? null : (guilds[0]?.guild_id ?? null),
  }
}
