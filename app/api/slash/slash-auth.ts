import { getIntegrationByBotSecret } from '@/lib/db/queries/integrations'
import { getDiscordGuildOrgId } from '@/lib/db/queries/discord-guilds'
import { DEFAULT_ORG_ID } from '@/lib/db/schema'
import { getBearerToken, matchesPlatformBotSecret } from '@/lib/http/bearer-auth'

// Shared by the two slash-command routes. Lives beside them rather than in
// lib/ because it resolves the platform credential to DEFAULT_ORG_ID, which
// only caller boundaries may do (see tests/unit/no-default-org.test.ts).

/** The org a bot credential speaks for, or null when it matches none. */
export async function orgForBotCredential(request: Request): Promise<number | null> {
  const bearerSecret = getBearerToken(request)
  if (!bearerSecret) return null
  const integration = await getIntegrationByBotSecret(bearerSecret, 'discord')
  if (integration) return integration.org_id
  if (matchesPlatformBotSecret(bearerSecret)) return DEFAULT_ORG_ID
  return null
}

/**
 * Whether a Discord slash command used in `guildId` may run for `orgId`.
 *
 * The bot credential names an org, and the command was used in a specific
 * server. Both must agree: a server connected to an org may only be served
 * with that org's credential, and a server connected to no org may only be
 * served by the default org (single-org installs configured from environment
 * variables, whose servers have no connection row).
 */
export async function guildBelongsToOrg(guildId: string, orgId: number): Promise<boolean> {
  const guildOrgId = await getDiscordGuildOrgId(guildId)
  if (guildOrgId === null) return orgId === DEFAULT_ORG_ID
  return guildOrgId === orgId
}
