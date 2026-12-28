'use server'

import { isReservedPlatformDomain } from '@/lib/email/platform-domains'
import crypto from 'crypto'
import { z } from 'zod'
import { refresh } from 'next/cache'
import { requireOrgAccess } from '@/lib/auth/org'
import {
  upsertIntegration,
  deleteIntegration,
  getIntegration,
  issueGoogleChatPairingCode,
} from '@/lib/db/queries/integrations'
import { updateDiscordGuildChannels, removeDiscordGuild, deleteDiscordConnection } from '@/lib/db/queries/discord-guilds'
import {
  listEmailDomains,
  getEmailDomainById,
  getEmailDomainByDomain,
  insertEmailDomain,
  updateEmailDomainStatus,
  deleteEmailDomain,
  deleteAllEmailDomains,
  MAX_EMAIL_DOMAINS_PER_ORG,
} from '@/lib/db/queries/email-domains'
import { registerDomain, checkDomainStatus, removeDomain } from '@/lib/email/domain'
import { getEmailOauthConnection, deleteEmailOauthConnection, markEmailOauthDisconnected } from '@/lib/db/queries/email-oauth'
import { getValidGmailAccessToken, revokeGmailToken, sendGmail } from '@/lib/email/gmail'
import { getValidOutlookAccessToken, revokeOutlookToken, sendOutlook } from '@/lib/email/outlook'
import { rateLimitShared } from '@/lib/ratelimit'
import { registerTelegramWebhook } from '@/lib/telegram/webhook'
import { assertPublicHttpsUrl, UnsafeUrlError } from '@/lib/http/safe-url'
import { generateBotSecret } from '@/lib/ingest/bot-secret'
import { isUniqueViolation } from '@/lib/ingest/db-errors'
import { MOCK_EXTERNALS } from '@/lib/mock-mode'
import { planRequiredFor } from '@/lib/billing/entitlements'
import { orgHasFeature } from '@/lib/billing/entitlements-server'
import { getDeploymentMode, type DeploymentMode } from '@/lib/billing/plans'
import { logger } from '@/lib/logger'
import { joinSlackChannels } from '@/lib/slack/join-channels'

/** Settings is a client component and can't read server env vars directly. */
export async function getCurrentDeploymentMode(): Promise<DeploymentMode> {
  return getDeploymentMode()
}

async function requireFeature(orgId: number, feature: 'discord_integration' | 'slack_integration' | 'google_chat_integration' | 'discourse_integration' | 'circle_integration'): Promise<string | null> {
  if (await orgHasFeature(orgId, feature)) return null
  const requiredPlan = planRequiredFor(feature)
  return `This integration requires the ${requiredPlan[0].toUpperCase()}${requiredPlan.slice(1)} plan or above — upgrade in Billing to connect it.`
}

// Discord bot tokens: base64(snowflake).timestamp.hmac
const DISCORD_TOKEN_RE = /^[A-Za-z0-9_-]{20,30}\.[A-Za-z0-9_-]{4,8}\.[A-Za-z0-9_-]{25,50}$/

const DiscordIntegrationSchema = z.object({
  botToken: z.string().optional(),
  escalationRoleId: z.string().optional(),
  confidenceThreshold: z.coerce.number().min(0).max(1).optional(),
  autoDeflectEnabled: z.coerce.boolean().optional(),
})

export async function saveDiscordIntegrationAction(
  _prevState: unknown,
  formData: FormData
): Promise<{ error?: string } | null> {
  const access = await requireOrgAccess(['owner', 'admin'])
  if (!access.ok) return { error: access.error }
  const orgId = access.orgId

  const gateError = await requireFeature(orgId, 'discord_integration')
  if (gateError) return { error: gateError }

  const parsed = DiscordIntegrationSchema.safeParse(Object.fromEntries(formData))
  if (!parsed.success) return { error: parsed.error.issues[0].message }

  const { botToken, escalationRoleId, confidenceThreshold, autoDeflectEnabled } = parsed.data

  // channelIds may come as checkboxes (multiple values) or a comma-separated string
  const rawChannelIds = formData.getAll('channelIds')
  const channelIdList = rawChannelIds
    .flatMap((v) => String(v).split(','))
    .map((s) => s.trim())
    .filter(Boolean)

  if (channelIdList.length === 0) return { error: 'At least one channel is required' }

  const existing = await getIntegration(orgId, 'discord')
  const isOAuthConnected = !!existing?.connected_guild_id

  // OAuth-connected orgs use the platform bot — no per-org token needed
  if (!isOAuthConnected) {
    const newToken = botToken?.trim() || null
    if (!newToken && !existing?.bot_token) {
      return { error: 'Bot token is required' }
    }

    if (newToken) {
      if (!DISCORD_TOKEN_RE.test(newToken)) {
        return { error: 'Invalid Discord bot token format' }
      }
      if (!MOCK_EXTERNALS) {
        const verify = await fetch('https://discord.com/api/v10/users/@me', {
          headers: { Authorization: `Bot ${newToken}` },
          signal: AbortSignal.timeout(10_000),
        })
        if (!verify.ok) {
          return { error: 'Discord rejected this token — check it and try again' }
        }
      }
    }

    const botSecret = existing?.bot_secret ?? generateBotSecret()
    await upsertIntegration({
      orgId,
      platform: 'discord',
      botToken: newToken ?? undefined,
      botSecret,
      channelIds: channelIdList,
      escalationRoleId: escalationRoleId?.trim() || null,
      confidenceThreshold: confidenceThreshold ?? null,
      autoDeflectEnabled,
    })
  } else {
    // OAuth path — update channels/settings only, preserve existing guild linkage
    await upsertIntegration({
      orgId,
      platform: 'discord',
      channelIds: channelIdList,
      escalationRoleId: escalationRoleId?.trim() || null,
      confidenceThreshold: confidenceThreshold ?? null,
      autoDeflectEnabled,
    })
  }

  refresh()

  return null
}

export async function deleteDiscordIntegrationAction(
  _prevState: unknown,
  _formData: FormData
): Promise<{ error?: string } | null> {
  const access = await requireOrgAccess(['owner', 'admin'])
  if (!access.ok) return { error: access.error }
  const orgId = access.orgId

  await deleteDiscordConnection(orgId)
  refresh()
  return null
}

// Automatic Deflections is one setting per org (integrations.autoDeflectEnabled),
// not per guild — OAuth-connected orgs have no legacy integrations row to
// edit it through (that card is legacy-manual-connect only), so this is the
// only path that can set it for them. Mirrors the bot_secret fallback in
// app/api/discord/callback/route.ts: an OAuth org always has a bot_secret by
// the time it can reach this (the callback ensures one), but generating a
// fresh one here too means flipping this toggle never fails/no-ops for an
// org whose integrations row is missing for any other reason.
export async function updateDiscordAutoDeflectAction(autoDeflectEnabled: boolean): Promise<{ error?: string } | null> {
  const access = await requireOrgAccess(['owner', 'admin'])
  if (!access.ok) return { error: access.error }
  const orgId = access.orgId

  const gateError = await requireFeature(orgId, 'discord_integration')
  if (gateError) return { error: gateError }

  const existing = await getIntegration(orgId, 'discord')
  const botSecret = existing?.bot_secret ?? generateBotSecret()
  // upsertIntegration always writes `enabled` (defaulting true when omitted,
  // not "leave as-is" like most of its other fields) — passing the current
  // value explicitly here, rather than leaving it out, keeps this toggle
  // from silently re-enabling a row someone deliberately disabled.
  await upsertIntegration({
    orgId,
    platform: 'discord',
    botSecret,
    autoDeflectEnabled,
    enabled: existing ? existing.enabled === 1 : true,
  })

  refresh()
  return null
}

// ── Discord — multi-server (OAuth-connected guilds) ─────────────────────────

export async function saveDiscordGuildChannelsAction(
  _prevState: unknown,
  formData: FormData
): Promise<{ error?: string } | null> {
  const access = await requireOrgAccess(['owner', 'admin'])
  if (!access.ok) return { error: access.error }
  const orgId = access.orgId

  const gateError = await requireFeature(orgId, 'discord_integration')
  if (gateError) return { error: gateError }

  const guildId = String(formData.get('guildId') ?? '').trim()
  if (!guildId) return { error: 'Missing guild id' }

  const rawChannelIds = formData.getAll('channelIds')
  const channelIdList = rawChannelIds
    .flatMap((v) => String(v).split(','))
    .map((s) => s.trim())
    .filter(Boolean)
  if (channelIdList.length === 0) return { error: 'At least one channel is required' }

  const escalationRoleId = String(formData.get('escalationRoleId') ?? '').trim() || null

  await updateDiscordGuildChannels(orgId, guildId, channelIdList, escalationRoleId)
  refresh()
  return null
}

export async function removeDiscordGuildAction(
  _prevState: unknown,
  formData: FormData
): Promise<{ error?: string } | null> {
  const access = await requireOrgAccess(['owner', 'admin'])
  if (!access.ok) return { error: access.error }
  const orgId = access.orgId

  const guildId = String(formData.get('guildId') ?? '').trim()
  if (!guildId) return { error: 'Missing guild id' }

  await removeDiscordGuild(orgId, guildId)
  refresh()
  return null
}

// ── Slack ─────────────────────────────────────────────────────────────────────

const SlackIntegrationSchema = z.object({
  botToken: z
    .string()
    .min(1, 'Bot token is required')
    .startsWith('xoxb-', 'Slack bot token must start with xoxb-'),
  // Optional in polling mode; required only if using Slack Events API webhooks
  signingSecret: z.string().optional(),
  teamId: z
    .string()
    .regex(/^T[A-Z0-9]{8,}$/, 'Team ID must start with T followed by uppercase letters/numbers'),
  channelIds: z.string().min(1, 'At least one channel ID is required'),
  escalationRoleId: z.string().optional(),
  confidenceThreshold: z.coerce.number().min(0).max(1).optional(),
})

export async function saveSlackIntegrationAction(
  _prevState: unknown,
  formData: FormData
): Promise<{ error?: string; warning?: string } | null> {
  const access = await requireOrgAccess(['owner', 'admin'])
  if (!access.ok) return { error: access.error }
  const orgId = access.orgId

  const gateError = await requireFeature(orgId, 'slack_integration')
  if (gateError) return { error: gateError }

  const parsed = SlackIntegrationSchema.safeParse(Object.fromEntries(formData))
  if (!parsed.success) return { error: parsed.error.issues[0].message }

  const { botToken, signingSecret, teamId, channelIds, escalationRoleId, confidenceThreshold } = parsed.data
  const channelIdList = channelIds
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)

  // Confirm the token really belongs to the workspace id being claimed.
  if (!MOCK_EXTERNALS) {
    const verified = await verifySlackWorkspace(botToken, teamId)
    if (!verified.ok) return { error: verified.error }
  }

  const { failed } = await joinSlackChannels(botToken, channelIdList)
  const warning = failed.length > 0
    ? `Joined ${channelIdList.length - failed.length}/${channelIdList.length} channels automatically. ` +
      `Private channels need a manual invite in Slack (Channel → Integrations → Add apps): ` +
      failed.map((f) => f.channelId).join(', ')
    : undefined

  // bot_secret authenticates this org's own traffic to /api/ingest (the
  // Slack poller's HTTP forward) — never generated here before, same gap
  // as the OAuth callback. Preserve an existing secret across re-saves,
  // same pattern every other platform's save action already uses.
  const existingIntegration = await getIntegration(orgId, 'slack')
  const botSecret = existingIntegration?.bot_secret ?? generateBotSecret()

  try {
    await upsertIntegration({
      orgId,
      platform: 'slack',
      botToken,
      botSecret,
      webhookSecret: signingSecret ?? null,
      teamId,
      channelIds: channelIdList,
      escalationRoleId: escalationRoleId?.trim() || null,
      confidenceThreshold: confidenceThreshold ?? null,
    })
  } catch (err) {
    if (isUniqueViolation(err)) return { error: 'That Slack workspace is already connected to another answerLoops workspace.' }
    throw err
  }

  refresh()
  return warning ? { warning } : null
}

export async function deleteSlackIntegrationAction(
  _prevState: unknown,
  _formData: FormData
): Promise<{ error?: string } | null> {
  const access = await requireOrgAccess(['owner', 'admin'])
  if (!access.ok) return { error: access.error }
  const orgId = access.orgId

  await deleteIntegration(orgId, 'slack')
  refresh()
  return null
}

// Asks Slack (auth.test) which workspace a bot token belongs to, so a workspace
// id typed into the form can only be saved alongside a token from that
// workspace.
async function verifySlackWorkspace(botToken: string, teamId: string): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const res = await fetch('https://slack.com/api/auth.test', {
      method: 'POST',
      headers: { Authorization: `Bearer ${botToken}` },
      signal: AbortSignal.timeout(10_000),
    })
    const data = await res.json() as { ok: boolean; team_id?: string; error?: string }
    if (!data.ok) return { ok: false, error: 'Slack rejected this bot token — check it and try again' }
    if (data.team_id !== teamId) return { ok: false, error: 'This bot token belongs to a different Slack workspace than the Team ID entered' }
    return { ok: true }
  } catch (err) {
    logger.warn('Slack auth.test request failed', { module: 'actions/integrations', error: err })
    return { ok: false, error: 'Could not reach Slack to verify the bot token — try again' }
  }
}

export async function saveSlackChannelsAction(
  _prevState: unknown,
  formData: FormData
): Promise<{ error?: string; warning?: string } | null> {
  const access = await requireOrgAccess(['owner', 'admin'])
  if (!access.ok) return { error: access.error }
  const orgId = access.orgId

  const gateError = await requireFeature(orgId, 'slack_integration')
  if (gateError) return { error: gateError }

  const channelIds = String(formData.get('channelIds') ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  if (channelIds.length === 0) return { error: 'Select at least one channel' }

  const escalationRoleId = String(formData.get('escalationRoleId') ?? '').trim() || null
  const confidenceThreshold = parseFloat(String(formData.get('confidenceThreshold') ?? '0.8'))
  const autoDeflectEnabled = formData.get('autoDeflectEnabled') === 'on'

  const existing = await getIntegration(orgId, 'slack')
  let warning: string | undefined
  if (existing?.bot_token) {
    const { failed } = await joinSlackChannels(existing.bot_token, channelIds)
    if (failed.length > 0) {
      warning = `Joined ${channelIds.length - failed.length}/${channelIds.length} channels automatically. ` +
        `Private channels need a manual invite in Slack (Channel → Integrations → Add apps): ` +
        failed.map((f) => f.channelId).join(', ')
    }
  }

  await upsertIntegration({
    orgId,
    platform: 'slack',
    channelIds,
    escalationRoleId,
    confidenceThreshold: isNaN(confidenceThreshold) ? null : confidenceThreshold,
    autoDeflectEnabled,
  })

  refresh()
  return warning ? { warning } : null
}

// ── Telegram ──────────────────────────────────────────────────────────────────

// Telegram bot tokens: {digits}:{alphanumeric+hyphen} e.g. 123456789:AAHdqTcv...
const TELEGRAM_TOKEN_RE = /^\d{8,12}:[A-Za-z0-9_-]{35}$/

const TelegramIntegrationSchema = z.object({
  botToken: z.string().optional(),
  chatIds: z.string().optional(),
  escalationUsername: z.string().optional(),
  confidenceThreshold: z.coerce.number().min(0).max(1).optional(),
})

export async function saveTelegramIntegrationAction(
  _prevState: unknown,
  formData: FormData
): Promise<{ error?: string; warning?: string } | null> {
  const access = await requireOrgAccess(['owner', 'admin'])
  if (!access.ok) return { error: access.error }
  const orgId = access.orgId

  const parsed = TelegramIntegrationSchema.safeParse(Object.fromEntries(formData))
  if (!parsed.success) return { error: parsed.error.issues[0].message }

  const { botToken, chatIds, escalationUsername, confidenceThreshold } = parsed.data
  // An unchecked switch submits nothing, so its absence means off.
  const autoDeflectEnabled = formData.get('autoDeflectEnabled') === 'on'
  const chatIdList = (chatIds ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)

  const existing = await getIntegration(orgId, 'telegram')

  const newToken = botToken?.trim() || null
  if (!newToken && !existing?.bot_token) {
    return { error: 'Bot token is required' }
  }

  if (newToken) {
    if (!TELEGRAM_TOKEN_RE.test(newToken)) {
      return { error: 'Invalid Telegram bot token format — should be: 123456789:AAHdqTcv...' }
    }
    if (!MOCK_EXTERNALS) {
      const verify = await fetch(`https://api.telegram.org/bot${newToken}/getMe`, { signal: AbortSignal.timeout(10_000) })
      if (!verify.ok) {
        return { error: 'Telegram rejected this token — check it and try again' }
      }
    }
  }

  const botSecret = existing?.bot_secret ?? generateBotSecret()

  await upsertIntegration({
    orgId,
    platform: 'telegram',
    botToken: newToken ?? undefined,
    botSecret,
    channelIds: chatIdList,
    escalationRoleId: escalationUsername?.trim() || null,
    confidenceThreshold: confidenceThreshold ?? null,
    autoDeflectEnabled,
  })

  refresh()

  // Register the webhook automatically so a freshly connected bot actually
  // receives messages — until this runs the integration shows as connected
  // but ingests nothing. A failure here doesn't fail the save (the token is
  // valid and stored); it comes back as a warning the caller can surface,
  // and the manual "Register webhook" button stays as the retry path.
  const effectiveToken = newToken ?? existing?.bot_token ?? null
  const baseUrl = process.env.TELEGRAM_WEBHOOK_BASE_URL ?? process.env.AUTH_URL
  if (effectiveToken && baseUrl && !MOCK_EXTERNALS) {
    const result = await registerTelegramWebhook(effectiveToken, botSecret, baseUrl)
    if (!result.ok) {
      return { warning: `Bot saved, but registering the webhook failed: ${result.error}. Use "Register webhook" in Settings to retry.` }
    }
  }

  return null
}

export async function deleteTelegramIntegrationAction(
  _prevState: unknown,
  _formData: FormData
): Promise<{ error?: string } | null> {
  const access = await requireOrgAccess(['owner', 'admin'])
  if (!access.ok) return { error: access.error }
  const orgId = access.orgId

  await deleteIntegration(orgId, 'telegram')
  refresh()
  return null
}

/**
 * Validates a customer-supplied site URL (https, public host) and returns it in
 * the canonical form stored in team_id: lowercase origin plus any path, without
 * a trailing slash.
 */
async function normalizePublicSiteUrl(
  raw: string,
  label: string,
  example: string
): Promise<{ url: string } | { error: string }> {
  try {
    const parsed = await assertPublicHttpsUrl(raw)
    return { url: `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '') }
  } catch (err) {
    if (err instanceof UnsafeUrlError) {
      return { error: `${label} must be a public https:// address (e.g. ${example})` }
    }
    throw err
  }
}

// ── Discourse ─────────────────────────────────────────────────────────────────

const DiscourseIntegrationSchema = z.object({
  siteUrl: z.string().optional(),
  apiKey: z.string().optional(),
  botUsername: z.string().optional(),
  categoryIds: z.string().optional(),
  escalationUser: z.string().optional(),
  confidenceThreshold: z.coerce.number().min(0).max(1).optional(),
})

export async function saveDiscourseIntegrationAction(
  _prevState: unknown,
  formData: FormData
): Promise<{ error?: string; webhookUrl?: string; webhookSecret?: string } | null> {
  const access = await requireOrgAccess(['owner', 'admin'])
  if (!access.ok) return { error: access.error }
  const orgId = access.orgId

  const gateError = await requireFeature(orgId, 'discourse_integration')
  if (gateError) return { error: gateError }

  const parsed = DiscourseIntegrationSchema.safeParse(Object.fromEntries(formData))
  if (!parsed.success) return { error: parsed.error.issues[0].message }

  const { siteUrl, apiKey, botUsername, categoryIds, escalationUser, confidenceThreshold } = parsed.data
  // An unchecked switch submits nothing, so its absence means off.
  const autoDeflectEnabled = formData.get('autoDeflectEnabled') === 'on'
  const categoryList = (categoryIds ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)

  const existing = await getIntegration(orgId, 'discourse')

  const rawSiteUrl = siteUrl?.trim().replace(/\/+$/, '') || existing?.team_id || null
  if (!rawSiteUrl) return { error: 'Discourse site URL is required' }
  const siteCheck = await normalizePublicSiteUrl(rawSiteUrl, 'Site URL', 'https://forum.example.com')
  if ('error' in siteCheck) return { error: siteCheck.error }
  const normalizedSiteUrl = siteCheck.url

  const newKey = apiKey?.trim() || null
  if (!newKey && !existing?.bot_token) return { error: 'API key is required' }

  const username = botUsername?.trim() || existing?.bot_username || null
  if (!username) return { error: 'Bot username is required' }

  // The inbound webhook HMAC secret — preserved across re-saves so a saved
  // webhook keeps verifying.
  const botSecret = existing?.bot_secret ?? generateBotSecret()

  try {
    await upsertIntegration({
      orgId,
      platform: 'discourse',
      botToken: newKey ?? undefined,
      botSecret,
      botUsername: username,
      teamId: normalizedSiteUrl,
      channelIds: categoryList,
      escalationRoleId: escalationUser?.trim() || null,
      confidenceThreshold: confidenceThreshold ?? null,
      autoDeflectEnabled,
    })
  } catch (err) {
    if (isUniqueViolation(err)) return { error: 'That Discourse site is already connected to another answerLoops workspace.' }
    throw err
  }

  refresh()

  const baseUrl = process.env.AUTH_URL ?? ''
  return { webhookUrl: `${baseUrl}/api/discourse/webhook`, webhookSecret: botSecret }
}

export async function deleteDiscourseIntegrationAction(
  _prevState: unknown,
  _formData: FormData
): Promise<{ error?: string } | null> {
  const access = await requireOrgAccess(['owner', 'admin'])
  if (!access.ok) return { error: access.error }
  const orgId = access.orgId

  await deleteIntegration(orgId, 'discourse')
  refresh()
  return null
}

// ── Circle ────────────────────────────────────────────────────────────────────

const CircleIntegrationSchema = z.object({
  communityUrl: z.string().optional(),
  apiToken: z.string().optional(),
  spaceIds: z.string().optional(),
  postAsEmail: z
    .string()
    .trim()
    .refine((value) => value === '' || z.email().safeParse(value).success, {
      message: 'Post replies as must be a member’s email address, or blank to post as the admin.',
    })
    .optional(),
  teamMemberIds: z
    .string()
    .refine((value) => value.split(',').map((s) => s.trim()).filter(Boolean).every((id) => /^\d+$/.test(id)), {
      message: 'Team member Circle IDs must be numeric member IDs, separated by commas.',
    })
    .optional(),
  confidenceThreshold: z.coerce.number().min(0).max(1).optional(),
})

export async function saveCircleIntegrationAction(
  _prevState: unknown,
  formData: FormData
): Promise<{ error?: string; webhookUrl?: string; webhookSecret?: string } | null> {
  const access = await requireOrgAccess(['owner', 'admin'])
  if (!access.ok) return { error: access.error }
  const orgId = access.orgId

  const gateError = await requireFeature(orgId, 'circle_integration')
  if (gateError) return { error: gateError }

  const parsed = CircleIntegrationSchema.safeParse(Object.fromEntries(formData))
  if (!parsed.success) return { error: parsed.error.issues[0].message }

  const { communityUrl, apiToken, spaceIds, postAsEmail, teamMemberIds, confidenceThreshold } = parsed.data
  const spaceList = (spaceIds ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  const teamMemberList = (teamMemberIds ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  // An unchecked switch submits nothing, so absence means off.
  const autoDeflectEnabled = formData.get('autoDeflectEnabled') === 'on'
  // Blank posts replies as the Admin API token's admin.
  const postAs = postAsEmail || null

  const existing = await getIntegration(orgId, 'circle')

  const rawCommunityUrl = communityUrl?.trim().replace(/\/+$/, '') || existing?.team_id || null
  if (!rawCommunityUrl) return { error: 'Circle community URL is required' }
  const communityCheck = await normalizePublicSiteUrl(rawCommunityUrl, 'Community URL', 'https://community.example.com')
  if ('error' in communityCheck) return { error: communityCheck.error }
  const normalizedUrl = communityCheck.url

  const newToken = apiToken?.trim() || null
  if (!newToken && !existing?.bot_token) return { error: 'API token is required' }

  // Per-org inbound secret — preserved across re-saves so a saved Workflow
  // keeps authenticating.
  const botSecret = existing?.bot_secret ?? generateBotSecret()

  await upsertIntegration({
    orgId,
    platform: 'circle',
    botToken: newToken ?? undefined,
    botSecret,
    teamId: normalizedUrl,
    channelIds: spaceList,
    // No escalation user is offered for Circle; saving null clears any value
    // stored by an earlier version of the form.
    escalationRoleId: null,
    confidenceThreshold: confidenceThreshold ?? null,
    botUsername: postAs,
    // The member id learned from earlier replies belongs to the previous
    // "post replies as" member, so it is forgotten when that member changes.
    ...((existing?.bot_username ?? null)?.toLowerCase() !== postAs?.toLowerCase() && { botUserId: null }),
    teamMemberIds: teamMemberList,
    autoDeflectEnabled,
  })

  refresh()

  const baseUrl = process.env.AUTH_URL ?? ''
  return { webhookUrl: `${baseUrl}/api/circle/webhook`, webhookSecret: botSecret }
}

/**
 * Replaces the Circle integration's inbound secret with a freshly generated
 * one. The previous secret stops resolving to this org as soon as the row is
 * written, so both Circle Workflows need the new header value.
 */
export async function rotateCircleSecretAction(): Promise<{ error?: string; webhookUrl?: string; webhookSecret?: string }> {
  const access = await requireOrgAccess(['owner', 'admin'])
  if (!access.ok) return { error: access.error }
  const orgId = access.orgId

  const gateError = await requireFeature(orgId, 'circle_integration')
  if (gateError) return { error: gateError }

  const existing = await getIntegration(orgId, 'circle')
  if (!existing || !existing.team_id || existing.enabled !== 1) return { error: 'Circle is not connected. Connect it first.' }

  const botSecret = generateBotSecret()
  // Only the secret is passed, so the community URL, token, spaces and
  // threshold are left as they are.
  await upsertIntegration({ orgId, platform: 'circle', botSecret })

  refresh()

  const baseUrl = process.env.AUTH_URL ?? ''
  return { webhookUrl: `${baseUrl}/api/circle/webhook`, webhookSecret: botSecret }
}

export async function deleteCircleIntegrationAction(
  _prevState: unknown,
  _formData: FormData
): Promise<{ error?: string } | null> {
  const access = await requireOrgAccess(['owner', 'admin'])
  if (!access.ok) return { error: access.error }
  const orgId = access.orgId

  await deleteIntegration(orgId, 'circle')
  refresh()
  return null
}

// ── Email ─────────────────────────────────────────────────────────────────────

const EmailIntegrationSchema = z.object({
  allowedSenders: z.string().optional(),
  escalationEmail: z.string().optional(),
  confidenceThreshold: z.coerce.number().min(0).max(1).optional(),
})

export async function saveEmailIntegrationAction(
  _prevState: unknown,
  formData: FormData
): Promise<{ error?: string; webhookSecret?: string } | null> {
  const access = await requireOrgAccess(['owner', 'admin'])
  if (!access.ok) return { error: access.error }
  const orgId = access.orgId

  const parsed = EmailIntegrationSchema.safeParse(Object.fromEntries(formData))
  if (!parsed.success) return { error: parsed.error.issues[0].message }

  const { allowedSenders, escalationEmail, confidenceThreshold } = parsed.data
  // An unchecked switch submits nothing, so its absence means off.
  const autoDeflectEnabled = formData.get('autoDeflectEnabled') === 'on'

  const senderList = (allowedSenders ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)

  const existing = await getIntegration(orgId, 'email')
  // bot_secret used as the webhook verification secret — stable per org
  const botSecret = existing?.bot_secret ?? generateBotSecret()

  await upsertIntegration({
    orgId,
    platform: 'email',
    botSecret,
    channelIds: senderList,
    escalationRoleId: escalationEmail?.trim() || null,
    confidenceThreshold: confidenceThreshold ?? null,
    autoDeflectEnabled,
  })

  refresh()
  // Return the secret so the UI can display it for webhook configuration
  return { webhookSecret: botSecret }
}

export async function deleteEmailIntegrationAction(
  _prevState: unknown,
  _formData: FormData
): Promise<{ error?: string } | null> {
  const access = await requireOrgAccess(['owner', 'admin'])
  if (!access.ok) return { error: access.error }
  const orgId = access.orgId

  for (const domain of await listEmailDomains(orgId)) {
    if (domain.provider_domain_id) await removeDomain(domain.provider_domain_id)
  }
  await deleteAllEmailDomains(orgId)

  await deleteIntegration(orgId, 'email')
  refresh()
  return null
}

// ── Email: verified custom domain (Phase 1 of the email integration redesign) ──

const DOMAIN_ADD_MAX = 10
const DOMAIN_ADD_WINDOW_MS = 60 * 60_000
const DOMAIN_UNAVAILABLE = "This domain can't be used. Try another, or contact support if you think this is a mistake."
// A pending panel asks for a check every 20 seconds per open tab; a second
// check inside this window is answered from the saved status instead of
// calling the email provider again.
const DOMAIN_CHECK_MIN_INTERVAL_MS = 8_000

const DomainIdSchema = z.object({ domainId: z.coerce.number().int().positive() })

const StartDomainVerificationSchema = z.object({
  domain: z
    .string()
    .trim()
    .min(1, 'Domain is required')
    .regex(/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/i, 'Invalid domain'),
})

export async function startEmailDomainVerificationAction(
  _prevState: unknown,
  formData: FormData
): Promise<{ error?: string } | null> {
  const access = await requireOrgAccess(['owner', 'admin'])
  if (!access.ok) return { error: access.error }
  const orgId = access.orgId

  const parsed = StartDomainVerificationSchema.safeParse(Object.fromEntries(formData))
  if (!parsed.success) return { error: parsed.error.issues[0].message }

  const domainName = parsed.data.domain.toLowerCase()
  if (isReservedPlatformDomain(domainName)) {
    return { error: 'This domain belongs to answerLoops. Use your own company domain.' }
  }

  const existing = await listEmailDomains(orgId)
  // Idempotent on repeat submits — don't re-register a domain this org already has.
  if (existing.some((d) => d.domain === domainName)) {
    refresh()
    return null
  }
  if (existing.length >= MAX_EMAIL_DOMAINS_PER_ORG) {
    return { error: `You can connect up to ${MAX_EMAIL_DOMAINS_PER_ORG} support domains. Remove one to add another.` }
  }

  // Every registration is a call to the email provider, so it is rate limited
  // per workspace in addition to the cap above.
  const limit = await rateLimitShared(`email-domain-add:${orgId}`, DOMAIN_ADD_MAX, DOMAIN_ADD_WINDOW_MS)
  if (!limit.ok) {
    const mins = Math.max(1, Math.ceil(limit.retryAfterMs / 60_000))
    return { error: `Too many domain attempts. Try again in ${mins} minute${mins === 1 ? '' : 's'}.` }
  }

  // A name another workspace holds gets the same answer whether or not it
  // exists elsewhere, so the message does not reveal who uses which domain.
  if (await getEmailDomainByDomain(domainName)) return { error: DOMAIN_UNAVAILABLE }

  const result = await registerDomain(domainName)
  if ('error' in result) return { error: result.error }

  const inserted = await insertEmailDomain({
    orgId,
    domain: domainName,
    providerDomainId: result.providerDomainId,
    dkim: result.dkim,
    returnPath: result.returnPath,
    receiving: result.receiving,
  })
  if (!inserted.ok) {
    // Registered at the provider but not saved here (limit reached or the
    // name was taken at the same moment): remove it so it is not left behind.
    await removeDomain(result.providerDomainId)
    return {
      error:
        inserted.reason === 'limit'
          ? `You can connect up to ${MAX_EMAIL_DOMAINS_PER_ORG} support domains. Remove one to add another.`
          : DOMAIN_UNAVAILABLE,
    }
  }

  refresh()
  return null
}

export async function checkEmailDomainVerificationAction(
  _prevState: unknown,
  formData: FormData
): Promise<{ error?: string; status?: string } | null> {
  const access = await requireOrgAccess(['owner', 'admin'])
  if (!access.ok) return { error: access.error }
  const orgId = access.orgId

  const parsedId = DomainIdSchema.safeParse({ domainId: formData.get('domainId') })
  if (!parsedId.success) return { error: 'No domain registered' }

  const existing = await getEmailDomainById(orgId, parsedId.data.domainId)
  if (!existing?.provider_domain_id) return { error: 'No domain registered' }

  const lastChecked = existing.last_checked_at ? Date.parse(existing.last_checked_at) : NaN
  if (existing.status !== 'verified' && Number.isFinite(lastChecked) && Date.now() - lastChecked < DOMAIN_CHECK_MIN_INTERVAL_MS) {
    return { status: existing.status }
  }

  const { status, error } = await checkDomainStatus(existing.provider_domain_id)
  if (error) return { error }
  await updateEmailDomainStatus(orgId, existing.id, status)

  // Flip the send path over the moment verification succeeds so reply.ts
  // picks it up without a separate action. A mailbox that is already
  // connected keeps sending replies: verifying a domain adds a way for mail
  // to arrive, and must not quietly move replies off the address the company
  // chose.
  if (status === 'verified') {
    const mailbox = await getEmailOauthConnection(orgId)
    const emailSendMethod = mailbox?.status === 'connected' ? 'oauth' : 'domain'
    await upsertIntegration({ orgId, platform: 'email', emailSendMethod })
  }

  refresh()
  return { status }
}

export async function removeEmailDomainAction(
  _prevState: unknown,
  formData: FormData
): Promise<{ error?: string } | null> {
  const access = await requireOrgAccess(['owner', 'admin'])
  if (!access.ok) return { error: access.error }
  const orgId = access.orgId

  const parsedId = DomainIdSchema.safeParse({ domainId: formData.get('domainId') })
  if (!parsedId.success) return { error: 'No domain registered' }

  const existing = await getEmailDomainById(orgId, parsedId.data.domainId)
  if (!existing) return { error: 'No domain registered' }
  if (existing.provider_domain_id) await removeDomain(existing.provider_domain_id)
  await deleteEmailDomain(orgId, existing.id)

  // Only when the last verified domain goes does the send path need to change:
  // fall back so reply.ts doesn't dead-end on a 'domain' method with no
  // verified row backing it, to the connected mailbox when there is one, else
  // the platform address.
  const stillVerified = (await listEmailDomains(orgId)).some((d) => d.status === 'verified')
  if (!stillVerified) {
    const mailbox = await getEmailOauthConnection(orgId)
    await upsertIntegration({
      orgId,
      platform: 'email',
      emailSendMethod: mailbox?.status === 'connected' ? 'oauth' : 'platform',
    })
  }
  refresh()
  return null
}

// ── Email: OAuth send-only mailbox connection (Phases 2/3 of the email integration redesign) ──
// Connect/reconnect is a redirect (app/api/email/gmail|outlook/install +
// callback), not a form action — the provider's consent screen requires a
// real page navigation. Disconnect is the only piece that fits the action
// pattern, and is shared across providers since at most one connection can
// exist per org (email_oauth_connections.orgId is unique).

export async function disconnectOauthAction(
  _prevState: unknown,
  _formData: FormData
): Promise<{ error?: string } | null> {
  const access = await requireOrgAccess(['owner', 'admin'])
  if (!access.ok) return { error: access.error }
  const orgId = access.orgId

  const existing = await getEmailOauthConnection(orgId)
  if (existing) {
    if (existing.provider === 'outlook') await revokeOutlookToken(existing.refresh_token)
    else await revokeGmailToken(existing.refresh_token)
    await deleteEmailOauthConnection(orgId)
  }

  // Fall back so reply.ts doesn't dead-end on an 'oauth' method with no row
  // backing it: to the verified domain when there is one, else the platform
  // address.
  const hasVerifiedDomain = (await listEmailDomains(orgId)).some((d) => d.status === 'verified')
  await upsertIntegration({
    orgId,
    platform: 'email',
    emailSendMethod: hasVerifiedDomain ? 'domain' : 'platform',
  })
  refresh()
  return null
}

const TEST_EMAIL_MAX = 5
const TEST_EMAIL_WINDOW_MS = 10 * 60_000

/**
 * Sends one short message through the connected mailbox, to that mailbox's
 * own address, so an owner or admin can confirm replies will go out. The
 * recipient is never taken from the request: it is always the connected
 * address.
 */
export async function sendTestEmailAction(
  _prevState: unknown,
  _formData: FormData
): Promise<{ error?: string; sentTo?: string } | null> {
  const access = await requireOrgAccess(['owner', 'admin'])
  if (!access.ok) return { error: access.error }
  const orgId = access.orgId

  const limit = await rateLimitShared(`email-test-send:${orgId}`, TEST_EMAIL_MAX, TEST_EMAIL_WINDOW_MS)
  if (!limit.ok) {
    const mins = Math.max(1, Math.ceil(limit.retryAfterMs / 60_000))
    return { error: `Too many test emails. Try again in ${mins} minute${mins === 1 ? '' : 's'}.` }
  }

  const connection = await getEmailOauthConnection(orgId)
  if (!connection || connection.status !== 'connected') {
    return { error: 'No mailbox is connected. Connect Gmail or Outlook first.' }
  }

  const label = connection.provider === 'outlook' ? 'Outlook' : 'Gmail'
  const to = connection.mailbox_address
  const subject = 'answerLoops test email'
  const text =
    'This is a test email from answerLoops.\n\n' +
    `It was sent through the ${label} mailbox you connected, to confirm that replies to your customers can go out from it. ` +
    'No customer received this message, and you do not need to do anything.'

  const token =
    connection.provider === 'outlook'
      ? await getValidOutlookAccessToken(connection)
      : await getValidGmailAccessToken(connection)
  if (typeof token !== 'string') {
    if (token.error === 'reauth_required') {
      await markEmailOauthDisconnected(orgId)
      refresh()
      return { error: `The ${label} connection was lost. Reconnect it, then try again.` }
    }
    return { error: `${label} could not be reached just now. Try again in a minute.` }
  }

  const result =
    connection.provider === 'outlook'
      ? await sendOutlook(token, { to, from: to, subject, text })
      : await sendGmail(token, { to, from: to, subject, text, headers: {} })
  if ('error' in result) {
    logger.warn('test email send failed', { module: 'actions/integrations', orgId, provider: connection.provider, error: result.error })
    return { error: `${label} did not accept the test email. Reconnect the mailbox and try again.` }
  }

  return { sentTo: to }
}

// ── Google Chat ───────────────────────────────────────────────────────────────

// Google Chat's unlisted-app model has no OAuth callback like Slack/Discord
// to learn which space belongs to which org — instead an org generates this
// one-time pairing code (single use, expires after 24 hours), a Workspace
// admin adds the app to a Chat space and posts `/connect <code>`, and
// app/api/google-chat/events/route.ts redeems the code and stores the space id
// (see completeGoogleChatPairing).
export async function generateGoogleChatConnectCodeAction(
  _prevState: unknown,
  _formData: FormData
): Promise<{ error?: string; connectCode?: string } | null> {
  const access = await requireOrgAccess(['owner', 'admin'])
  if (!access.ok) return { error: access.error }
  const orgId = access.orgId

  const gateError = await requireFeature(orgId, 'google_chat_integration')
  if (gateError) return { error: gateError }

  // Already paired to a space — issuing a new code here would have no
  // legitimate use, and re-pairing must never move a connected integration.
  // Idempotent otherwise: an unexpired pending code is returned as-is, so a
  // double-submit or a stale client can't invalidate a code the user may have
  // already posted into a space.
  const issued = await issueGoogleChatPairingCode(orgId, `gc_${crypto.randomBytes(12).toString('hex')}`)
  if (issued.status === 'already_paired') {
    return { error: 'Google Chat is already connected. Disconnect first to generate a new code.' }
  }

  refresh()
  return { connectCode: issued.code }
}

export async function saveGoogleChatSettingsAction(
  _prevState: unknown,
  formData: FormData
): Promise<{ error?: string } | null> {
  const access = await requireOrgAccess(['owner', 'admin'])
  if (!access.ok) return { error: access.error }
  const orgId = access.orgId

  const gateError = await requireFeature(orgId, 'google_chat_integration')
  if (gateError) return { error: gateError }

  const escalationUserId = String(formData.get('escalationUserId') ?? '').trim() || null
  const confidenceThreshold = parseFloat(String(formData.get('confidenceThreshold') ?? '0.8'))
  const autoDeflectEnabled = formData.get('autoDeflectEnabled') === 'on'

  await upsertIntegration({
    orgId,
    platform: 'google_chat',
    escalationRoleId: escalationUserId,
    confidenceThreshold: isNaN(confidenceThreshold) ? null : confidenceThreshold,
    autoDeflectEnabled,
  })

  refresh()
  return null
}

export async function deleteGoogleChatIntegrationAction(
  _prevState: unknown,
  _formData: FormData
): Promise<{ error?: string } | null> {
  const access = await requireOrgAccess(['owner', 'admin'])
  if (!access.ok) return { error: access.error }
  const orgId = access.orgId

  await deleteIntegration(orgId, 'google_chat')
  refresh()
  return null
}
