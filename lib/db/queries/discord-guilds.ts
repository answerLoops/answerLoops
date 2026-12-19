import { eq, and } from 'drizzle-orm'
import { getDb } from '../drizzle'
import { discordGuilds, integrations } from '../schema'

export interface DiscordGuild {
  id: number
  org_id: number
  guild_id: string
  guild_name: string | null
  channel_ids: string | null
  escalation_role_id: string | null
  enabled: number
  created_at: string
  updated_at: string
}

export class DiscordGuildTakenError extends Error {
  constructor(guildId: string) {
    super(`Discord server ${guildId} is already connected to another answerLoops org`)
    this.name = 'DiscordGuildTakenError'
  }
}

function toDiscordGuild(row: typeof discordGuilds.$inferSelect): DiscordGuild {
  return {
    id: row.id,
    org_id: row.orgId,
    guild_id: row.guildId,
    guild_name: row.guildName,
    channel_ids: row.channelIds,
    escalation_role_id: row.escalationRoleId,
    enabled: row.enabled,
    created_at: row.createdAt,
    updated_at: row.updatedAt,
  }
}

export async function listDiscordGuilds(orgId: number): Promise<DiscordGuild[]> {
  const rows = await getDb()
    .select()
    .from(discordGuilds)
    .where(eq(discordGuilds.orgId, orgId))
    .orderBy(discordGuilds.createdAt)
  return rows.map(toDiscordGuild)
}

export async function getDiscordGuildByGuildId(guildId: string): Promise<DiscordGuild | null> {
  const [row] = await getDb()
    .select()
    .from(discordGuilds)
    .where(and(eq(discordGuilds.guildId, guildId), eq(discordGuilds.enabled, 1)))
    .limit(1)
  return row ? toDiscordGuild(row) : null
}

/**
 * The org a Discord server is connected to, whether or not that connection is
 * currently enabled. Used to check that a request made on a server's behalf
 * comes from the org that owns it.
 */
export async function getDiscordGuildOrgId(guildId: string): Promise<number | null> {
  const [row] = await getDb()
    .select({ orgId: discordGuilds.orgId })
    .from(discordGuilds)
    .where(eq(discordGuilds.guildId, guildId))
    .limit(1)
  return row ? row.orgId : null
}

/** Connects a new Discord server to an org. Idempotent if this org already owns it; throws if another org does. */
export async function addDiscordGuild(orgId: number, guildId: string, guildName?: string | null): Promise<DiscordGuild> {
  const existing = await getDiscordGuildByGuildId(guildId)
  if (existing) {
    if (existing.org_id !== orgId) throw new DiscordGuildTakenError(guildId)
    return existing
  }

  const [row] = await getDb()
    .insert(discordGuilds)
    .values({ orgId, guildId, guildName: guildName ?? null })
    .returning()
  return toDiscordGuild(row)
}

export async function updateDiscordGuildChannels(
  orgId: number,
  guildId: string,
  channelIds: string[],
  escalationRoleId?: string | null
): Promise<void> {
  await getDb()
    .update(discordGuilds)
    .set({
      channelIds: JSON.stringify(channelIds),
      escalationRoleId: escalationRoleId !== undefined ? escalationRoleId : undefined,
      updatedAt: new Date().toISOString(),
    })
    .where(and(eq(discordGuilds.orgId, orgId), eq(discordGuilds.guildId, guildId)))
}

export async function removeDiscordGuild(orgId: number, guildId: string): Promise<void> {
  await getDb()
    .delete(discordGuilds)
    .where(and(eq(discordGuilds.orgId, orgId), eq(discordGuilds.guildId, guildId)))
}

/**
 * Disconnects Discord for an org: removes every connected server and the
 * org's Discord integration row together. The bot resolves a server's org
 * from discord_guilds and its credential from the integration row, so the
 * two must never be left out of step — a server row without its integration
 * row is a connection with no credential behind it.
 */
export async function deleteDiscordConnection(orgId: number): Promise<void> {
  await getDb().transaction(async (tx) => {
    await tx.delete(discordGuilds).where(eq(discordGuilds.orgId, orgId))
    await tx
      .delete(integrations)
      .where(and(eq(integrations.orgId, orgId), eq(integrations.platform, 'discord')))
  })
}

export function parseDiscordGuildChannelIds(guild: DiscordGuild): string[] {
  if (!guild.channel_ids) return []
  try {
    return JSON.parse(guild.channel_ids) as string[]
  } catch {
    return []
  }
}
