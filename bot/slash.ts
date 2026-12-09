import {
  REST,
  Routes,
  SlashCommandBuilder,
  ChatInputCommandInteraction,
  TextChannel,
  Collection,
  Message,
  InteractionContextType,
} from 'discord.js'
import { logger } from '../lib/logger'

const MOD = 'bot/slash'

const SLASH_COMMANDS = [
  new SlashCommandBuilder()
    .setName('ask')
    .setDescription('Ask the AI a question — answered instantly from the knowledge base')
    .setContexts(InteractionContextType.Guild)
    .addStringOption((opt) =>
      opt.setName('question').setDescription('Your question').setRequired(true).setMinLength(5).setMaxLength(1000)
    )
    .toJSON(),

  new SlashCommandBuilder()
    .setName('summarize')
    .setDescription('Summarize the last 20 messages in this channel into bullet points')
    .setContexts(InteractionContextType.Guild)
    .addIntegerOption((opt) =>
      opt.setName('count').setDescription('Number of messages to summarize (default 20, max 50)').setRequired(false).setMinValue(5).setMaxValue(50)
    )
    .toJSON(),
]

export async function registerSlashCommands(token: string, applicationId: string, guildId?: string): Promise<void> {
  const rest = new REST().setToken(token)
  try {
    const route = guildId
      ? Routes.applicationGuildCommands(applicationId, guildId)
      : Routes.applicationCommands(applicationId)
    await rest.put(route, { body: SLASH_COMMANDS })
    logger.info('slash commands registered', { module: MOD, guildId: guildId ?? 'global', count: SLASH_COMMANDS.length })
  } catch (err) {
    logger.error('failed to register slash commands', { module: MOD, error: err })
  }
}

/**
 * Replies carry model-written text, which can be steered by whoever asked the
 * question. Posting it with no allowed mention types means `@everyone`, `@here`
 * and role or user pings in it render as plain text instead of notifying anyone.
 */
export const NO_MENTIONS = { parse: [] } as const

export const SLASH_NOT_CONNECTED_MESSAGE =
  'answerLoops is not set up for this server yet. An admin can connect it from Integrations → Discord.'

/** What to tell the member when the app refused the command. */
export function slashFailureMessage(status: number, fallback: string): string {
  if (status === 403) return SLASH_NOT_CONNECTED_MESSAGE
  if (status === 402) return 'This server has reached its monthly AI answer limit.'
  if (status === 429) return 'Too many requests right now. Please try again in a minute.'
  return fallback
}

export interface SlashConfig {
  targetUrl: string
  botSecret: string
}

export async function handleAsk(interaction: ChatInputCommandInteraction, cfg: SlashConfig): Promise<void> {
  const question = interaction.options.getString('question', true)
  await interaction.deferReply()

  try {
    const res = await fetch(`${cfg.targetUrl}/api/slash/ask`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.botSecret}` },
      body: JSON.stringify({ question, channel_id: interaction.channelId, guild_id: interaction.guildId }),
    })

    if (!res.ok) {
      const body = await res.text()
      logger.error('/api/slash/ask failed', { module: MOD, status: res.status, body })
      await interaction.editReply(slashFailureMessage(res.status, 'Sorry, the AI failed to answer. Please try again.'))
      return
    }

    const { answer } = (await res.json()) as { answer: string }
    await interaction.editReply({ content: answer.slice(0, 2000), allowedMentions: NO_MENTIONS })
  } catch (err) {
    logger.error('handleAsk error', { module: MOD, error: err })
    await interaction.editReply('Something went wrong. Please try again.').catch(() => null)
  }
}

export async function handleSummarize(interaction: ChatInputCommandInteraction, cfg: SlashConfig): Promise<void> {
  const count = interaction.options.getInteger('count') ?? 20
  await interaction.deferReply()

  try {
    const channel = interaction.channel as TextChannel
    const fetched: Collection<string, Message> = await channel.messages.fetch({ limit: count })
    const messages = fetched
      .filter((m) => !m.author.bot || m.content.length > 0)
      .sort((a, b) => a.createdTimestamp - b.createdTimestamp)
      .map((m) => `${m.author.username}: ${m.content}`)

    if (messages.length === 0) {
      await interaction.editReply('No messages to summarize.')
      return
    }

    const res = await fetch(`${cfg.targetUrl}/api/slash/summarize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.botSecret}` },
      body: JSON.stringify({ messages, channel_id: interaction.channelId, guild_id: interaction.guildId }),
    })

    if (!res.ok) {
      logger.error('/api/slash/summarize failed', { module: MOD, status: res.status })
      await interaction.editReply(slashFailureMessage(res.status, 'Failed to summarize. Please try again.'))
      return
    }

    const { summary } = (await res.json()) as { summary: string }
    await interaction.editReply({
      content: `**Thread summary (last ${messages.length} messages):**\n\n${summary}`.slice(0, 2000),
      allowedMentions: NO_MENTIONS,
    })
  } catch (err) {
    logger.error('handleSummarize error', { module: MOD, error: err })
    await interaction.editReply('Something went wrong. Please try again.').catch(() => null)
  }
}
