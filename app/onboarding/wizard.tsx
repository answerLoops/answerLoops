'use client'

import { useActionState, useCallback, useEffect, useRef, useState } from 'react'
import { useSearchParams, useRouter } from 'next/navigation'
import { Logo } from '@/components/logo'
import { updateWorkspaceNameAction, completeOnboardingAction } from '@/lib/actions/onboarding'
import { saveDiscordIntegrationAction, saveDiscordGuildChannelsAction, saveSlackChannelsAction } from '@/lib/actions/integrations'
import { ingestUrlAction } from '@/lib/actions/ingest-url'
import type { IngestUrlResult } from '@/lib/actions/ingest-url'
import { getWidgetTokenAction } from '@/lib/actions/widget'
import { PROVIDER_HOSTS, redirectToProvider } from '@/lib/url/provider-redirect'
import { WORKSPACE_NAME_MAX } from '@/lib/workspace/name'
import type { KnowledgeReadiness } from '@/lib/kb/readiness'
import { NO_SETUP_CHANNELS, connectErrorMessage, parseSetupStep, type SetupChannels, type SetupStep } from '@/lib/onboarding/setup-state'
import { useKnowledgeReadiness } from './use-knowledge-readiness'

// ── Icons ─────────────────────────────────────────────────────────────────────

function DiscordIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="currentColor">
      <path d="M20.317 4.37a19.791 19.791 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.736 19.736 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057c.002.022.015.043.033.055a19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028 14.09 14.09 0 0 0 1.226-1.994.076.076 0 0 0-.041-.106 13.107 13.107 0 0 1-1.872-.892.077.077 0 0 1-.008-.128 10.2 10.2 0 0 0 .372-.292.074.074 0 0 1 .077-.01c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.006.127 12.299 12.299 0 0 1-1.873.892.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.839 19.839 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.03zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418z"/>
    </svg>
  )
}

function SlackIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="currentColor">
      <path d="M5.042 15.165a2.528 2.528 0 0 1-2.52 2.523A2.528 2.528 0 0 1 0 15.165a2.527 2.527 0 0 1 2.522-2.52h2.52v2.52zm1.271 0a2.527 2.527 0 0 1 2.521-2.52 2.527 2.527 0 0 1 2.521 2.52v6.313A2.528 2.528 0 0 1 8.834 24a2.528 2.528 0 0 1-2.521-2.522v-6.313zM8.834 5.042a2.528 2.528 0 0 1-2.521-2.52A2.528 2.528 0 0 1 8.834 0a2.528 2.528 0 0 1 2.521 2.522v2.52H8.834zm0 1.271a2.528 2.528 0 0 1 2.521 2.521 2.528 2.528 0 0 1-2.521 2.521H2.522A2.528 2.528 0 0 1 0 8.834a2.528 2.528 0 0 1 2.522-2.521h6.312zm10.122 2.521a2.528 2.528 0 0 1 2.522-2.521A2.528 2.528 0 0 1 24 8.834a2.528 2.528 0 0 1-2.522 2.521h-2.522V8.834zm-1.268 0a2.528 2.528 0 0 1-2.523 2.521 2.527 2.527 0 0 1-2.52-2.521V2.522A2.527 2.527 0 0 1 15.165 0a2.528 2.528 0 0 1 2.523 2.522v6.312zm-2.523 10.122a2.528 2.528 0 0 1 2.523 2.522A2.528 2.528 0 0 1 15.165 24a2.527 2.527 0 0 1-2.52-2.522v-2.522h2.52zm0-1.268a2.527 2.527 0 0 1-2.52-2.523 2.526 2.526 0 0 1 2.52-2.52h6.313A2.527 2.527 0 0 1 24 15.165a2.528 2.528 0 0 1-2.522 2.523h-6.313z"/>
    </svg>
  )
}

function GitHubIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="currentColor">
      <path d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61-.546-1.385-1.333-1.754-1.333-1.754-1.089-.744.083-.729.083-.729 1.205.084 1.839 1.237 1.839 1.237 1.07 1.834 2.807 1.304 3.492.997.108-.775.418-1.305.762-1.604-2.665-.303-5.467-1.334-5.467-5.93 0-1.31.469-2.381 1.236-3.221-.124-.303-.535-1.524.117-3.176 0 0 1.008-.322 3.301 1.23A11.51 11.51 0 0 1 12 5.803c1.02.005 2.047.138 3.006.404 2.291-1.552 3.297-1.23 3.297-1.23.653 1.653.242 2.874.118 3.176.77.84 1.235 1.911 1.235 3.221 0 4.609-2.807 5.624-5.479 5.921.43.372.814 1.103.814 2.222 0 1.606-.015 2.898-.015 3.293 0 .322.216.694.825.576C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12"/>
    </svg>
  )
}

function WidgetIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75">
      <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" strokeLinecap="round" strokeLinejoin="round"/>
    </svg>
  )
}

// ── Shared UI ──────────────────────────────────────────────────────────────────

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div>
      <label className="block text-xs font-semibold text-ink-500 mb-1.5 uppercase tracking-wider">{label}</label>
      {hint && <p className="text-xs text-ink-400 mb-2">{hint}</p>}
      {children}
    </div>
  )
}

const inputCls = 'w-full rounded-lg border border-border bg-surface-muted px-4 py-3 text-sm text-ink-900 placeholder-ink-400 focus:border-brand-400 focus:bg-white focus:outline-none focus:ring-2 focus:ring-brand-100 transition-colors'

function PrimaryButton({ pending, label, pendingLabel, color, type = 'submit', onClick }: {
  pending?: boolean; label: string; pendingLabel?: string
  color?: 'discord' | 'slack' | 'default'
  type?: 'submit' | 'button'
  onClick?: () => void
}) {
  const colors =
    color === 'discord'  ? 'bg-[#5865F2] hover:bg-[#4752c4] text-white shadow-[#5865F2]/25' :
    color === 'slack'    ? 'bg-[#4A154B] hover:bg-[#3d1040] text-white shadow-[#4A154B]/25' :
                           'bg-[#082e50] hover:bg-[#0a3a63] text-white shadow-[#082e50]/25'
  return (
    <button
      type={type}
      disabled={pending}
      onClick={onClick}
      className={`w-full rounded-lg px-4 py-3 text-sm font-semibold shadow-md transition-all disabled:opacity-50 disabled:shadow-none ${colors}`}
    >
      {pending ? (pendingLabel ?? label) : label}
    </button>
  )
}

function PlatformCard({ icon, label, badge, bg, borderColor, onClick }: {
  icon: React.ReactNode; label: string; badge?: string; bg: string; borderColor: string; onClick: () => void
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`relative flex flex-col items-center gap-3 rounded-2xl border-2 p-5 text-sm font-semibold text-ink-700 transition-all hover:shadow-md active:scale-[0.98] ${badge ? 'pt-7' : ''} ${bg} ${borderColor}`}
    >
      {badge && (
        <span className="absolute top-2 right-2 text-[0.5625rem] font-bold uppercase tracking-wider text-white bg-brand-500 rounded-full px-1.5 py-0.5 leading-tight">
          {badge}
        </span>
      )}
      {icon}
      {label}
    </button>
  )
}

function BackButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="inline-flex items-center gap-1 text-xs font-medium text-ink-400 hover:text-ink-600 transition-colors">
      <svg className="h-3 w-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
        <path d="M15 18l-6-6 6-6" strokeLinecap="round" strokeLinejoin="round"/>
      </svg>
      Back
    </button>
  )
}

function CheckIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
      <path d="M20 6L9 17l-5-5" strokeLinecap="round" strokeLinejoin="round"/>
    </svg>
  )
}

function Spinner({ className }: { className?: string }) {
  return (
    <svg className={`animate-spin ${className}`} viewBox="0 0 24 24" fill="none">
      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"/>
      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"/>
    </svg>
  )
}

// ── Step 1: Name ───────────────────────────────────────────────────────────────

function NameStep({ onDone, initialName }: { onDone: () => void; initialName: string }) {
  const [state, formAction, pending] = useActionState(
    async (prev: unknown, fd: FormData) => {
      const result = await updateWorkspaceNameAction(prev, fd)
      if (!result?.error) onDone()
      return result
    },
    null
  )

  return (
    <div className="space-y-8">
      <div className="space-y-1.5">
        <h2 className="text-xl font-bold text-ink-900">Name your workspace</h2>
        <p className="text-sm text-ink-500">This is how your team will identify this workspace. You can change it later in Settings.</p>
      </div>
      <form action={formAction} className="space-y-6">
        <Field label="Workspace name">
          <input
            name="name"
            type="text"
            defaultValue={initialName}
            placeholder="Acme Community"
            maxLength={WORKSPACE_NAME_MAX}
            className={inputCls}
            required
            autoFocus
          />
        </Field>
        {(state as { error?: string } | null)?.error && (
          <p className="text-xs text-red-500 bg-red-50 rounded-lg px-3 py-2">{(state as { error?: string }).error}</p>
        )}
        <PrimaryButton pending={pending} label="Continue →" pendingLabel="Saving…" />
      </form>
    </div>
  )
}

// ── Step 2: Connect ────────────────────────────────────────────────────────────

type Platform = 'discord' | 'slack' | 'github' | 'widget' | null
type ChannelSetup = 'support' | 'widget' | null
// 'ready': the workspace could already answer before this step added anything.
type KnowledgeSetup = 'ready' | 'added' | 'importing' | 'failed' | null
type DiscordSubStep = 'choose' | 'invite' | 'channels' | 'manual'

interface GuildChannel { id: string; name: string }
interface Guild { id: string; name: string; channels: GuildChannel[] }

const BOT_PERMISSIONS = '85056'

function DiscordFlow({ onDone, onBack, oauthGuildId }: { onDone: () => void; onBack: () => void; oauthGuildId?: string }) {
  const [subStep, setSubStep] = useState<DiscordSubStep>(oauthGuildId ? 'channels' : 'choose')
  const [inviteUrl, setInviteUrl] = useState<string | null>(null)
  // The URL lookup starts on mount unless we just returned from Discord OAuth,
  // so it is already "loading" on the first render.
  const [loadingUrl, setLoadingUrl] = useState(!oauthGuildId)
  // manual flow state
  const [clientId, setClientId] = useState('')
  const [botToken, setBotToken] = useState('')
  const [guilds, setGuilds] = useState<Guild[]>([])
  const [selectedGuild, setSelectedGuild] = useState('')
  const [selectedChannels, setSelectedChannels] = useState<Set<string>>(new Set())
  // Already fetching on the first render when we just returned from OAuth
  // (the effect below starts that request).
  const [fetching, setFetching] = useState(!!oauthGuildId)
  const [fetchError, setFetchError] = useState('')
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')

  // Check if platform has DISCORD_CLIENT_ID configured (1-click mode)
  useEffect(() => {
    if (oauthGuildId) return
    fetch('/api/discord/invite-url?from=onboarding')
      .then((r) => r.json())
      .then((data: { url?: string; error?: string }) => {
        if (data.url) setInviteUrl(data.url)
      })
      .catch(() => {})
      .finally(() => setLoadingUrl(false))
  }, [oauthGuildId])

  // Just returned from 1-click Discord OAuth — the bot already joined the
  // server, but no channels are monitored yet. Fetch this guild's channels
  // using the platform bot token (same endpoint Settings uses) and land
  // straight on the channel picker instead of silently completing with
  // zero channels monitored.
  useEffect(() => {
    if (!oauthGuildId) return
    fetch(`/api/discord/guilds?guild_id=${oauthGuildId}`)
      .then((r) => r.json())
      .then((data: { guildId?: string; channels?: GuildChannel[]; error?: string }) => {
        if (data.error || !data.channels) {
          setFetchError(data.error ?? 'Could not load channels for this server.')
          return
        }
        setGuilds([{ id: oauthGuildId, name: 'Your server', channels: data.channels }])
        setSelectedGuild(oauthGuildId)
      })
      .catch(() => setFetchError('Failed to reach Discord — check your internet connection.'))
      .finally(() => setFetching(false))
  }, [oauthGuildId])

  const manualInviteUrl = clientId.trim()
    ? `https://discord.com/oauth2/authorize?client_id=${clientId.trim()}&scope=bot&permissions=${BOT_PERMISSIONS}`
    : ''

  async function fetchGuilds(token: string) {
    setFetching(true)
    setFetchError('')
    try {
      const res = await fetch('/api/discord/guilds', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token }),
      })
      const data = await res.json() as Guild[] | { error: string }
      if ('error' in data) { setFetchError(data.error); return }
      setGuilds(data)
      if (data.length === 1) setSelectedGuild(data[0].id)
      setSubStep('channels')
    } catch {
      setFetchError('Failed to reach Discord — check your internet connection.')
    } finally {
      setFetching(false)
    }
  }

  async function save() {
    if (!selectedGuild || selectedChannels.size === 0) return
    setSaving(true); setSaveError('')
    const fd = new FormData()
    fd.set('channelIds', [...selectedChannels].join(','))
    let result: { error?: string } | null
    if (oauthGuildId) {
      fd.set('guildId', oauthGuildId)
      result = await saveDiscordGuildChannelsAction(null, fd) as { error?: string } | null
    } else {
      fd.set('botToken', botToken)
      result = await saveDiscordIntegrationAction(null, fd) as { error?: string } | null
    }
    if (result?.error) { setSaveError(result.error); setSaving(false); return }
    onDone()
  }

  function toggleChannel(id: string) {
    setSelectedChannels((prev) => {
      const next = new Set(prev); next.has(id) ? next.delete(id) : next.add(id); return next
    })
  }

  const activeGuild = guilds.find((g) => g.id === selectedGuild)

  // 1-click: navigate current tab to Discord OAuth, callback returns to /onboarding?discord_connected=1
  if (subStep === 'choose' && !loadingUrl) {
    return (
      <div className="space-y-5">
        <BackButton onClick={onBack} />
        {inviteUrl ? (
          <>
            <div className="space-y-1.5">
              <p className="text-sm font-semibold text-ink-800">Add answerLoops to your Discord server</p>
              <p className="text-xs text-ink-500">Click below, pick your server, click Authorize — you'll be brought right back.</p>
            </div>
            <a
              href={inviteUrl}
              className="flex items-center justify-center gap-2 w-full rounded-lg bg-[#5865F2] hover:bg-[#4752c4] px-4 py-3 text-sm font-semibold text-white transition-all shadow-md shadow-[#5865F2]/25"
            >
              <DiscordIcon className="h-4 w-4" />
              Add to Discord — 1 click →
            </a>
            <button type="button" onClick={() => setSubStep('manual')} className="w-full text-center text-xs text-ink-400 hover:text-ink-600 transition-colors">
              Already have a bot? Use manual setup instead
            </button>
          </>
        ) : (
          // Platform has no DISCORD_CLIENT_ID — manual flow
          <div className="space-y-4">
            <div className="rounded-lg border border-blue-100 bg-blue-50 px-4 py-3 text-xs text-blue-700 space-y-1.5">
              <p className="font-semibold">2 things needed from Discord Developer Portal</p>
              <ol className="list-decimal list-inside space-y-1 text-blue-600">
                <li>Go to <span className="font-mono">discord.com/developers</span> → New Application</li>
                <li>Bot tab → Reset Token → copy it below</li>
                <li>Enable <strong>Message Content Intent</strong> under Privileged Gateway Intents → Save</li>
                <li>Copy <strong>Application ID</strong> from General Information → paste below</li>
              </ol>
            </div>
            <Field label="Application ID" hint="General Information tab — 'Application ID'">
              <input type="text" value={clientId} onChange={(e) => setClientId(e.target.value)} placeholder="123456789012345678" className={inputCls} />
            </Field>
            <Field label="Bot Token" hint="Bot tab → Reset Token">
              <input type="password" autoComplete="new-password" value={botToken} onChange={(e) => setBotToken(e.target.value)} placeholder="Paste your bot token" className={inputCls} />
            </Field>
            <button
              type="button"
              disabled={!clientId.trim() || !botToken.trim()}
              onClick={() => setSubStep('invite')}
              className="w-full rounded-lg bg-[#5865F2] hover:bg-[#4752c4] disabled:opacity-50 px-4 py-3 text-sm font-semibold text-white transition-all"
            >
              Continue →
            </button>
          </div>
        )}
      </div>
    )
  }

  if (subStep === 'manual') {
    return (
      <div className="space-y-4">
        <BackButton onClick={() => setSubStep('choose')} />
        <div className="rounded-lg border border-blue-100 bg-blue-50 px-4 py-3 text-xs text-blue-700 space-y-1.5">
          <p className="font-semibold">Setup from Discord Developer Portal</p>
          <ol className="list-decimal list-inside space-y-1 text-blue-600">
            <li>Go to <span className="font-mono">discord.com/developers</span> → New Application</li>
            <li>Bot tab → Reset Token → copy it below</li>
            <li>Enable <strong>Message Content Intent</strong> under Privileged Gateway Intents → Save</li>
            <li>Copy <strong>Application ID</strong> from General Information → paste below</li>
          </ol>
        </div>
        <Field label="Application ID" hint="General Information tab">
          <input type="text" value={clientId} onChange={(e) => setClientId(e.target.value)} placeholder="123456789012345678" className={inputCls} />
        </Field>
        <Field label="Bot Token" hint="Bot tab → Reset Token">
          <input type="password" autoComplete="new-password" value={botToken} onChange={(e) => setBotToken(e.target.value)} placeholder="Paste your bot token" className={inputCls} />
        </Field>
        <button
          type="button"
          disabled={!clientId.trim() || !botToken.trim()}
          onClick={() => setSubStep('invite')}
          className="w-full rounded-lg bg-[#5865F2] hover:bg-[#4752c4] disabled:opacity-50 px-4 py-3 text-sm font-semibold text-white transition-all"
        >
          Continue →
        </button>
      </div>
    )
  }

  if (subStep === 'invite') {
    return (
      <div className="space-y-5">
        <BackButton onClick={() => setSubStep('choose')} />
        <div className="space-y-1">
          <p className="text-sm font-semibold text-ink-800">Add the bot to your Discord server</p>
          <p className="text-xs text-ink-500">Click below, pick your server, then come back here.</p>
        </div>
        <a href={manualInviteUrl} target="_blank" rel="noopener noreferrer"
          className="flex items-center justify-center gap-2 w-full rounded-lg bg-[#5865F2] hover:bg-[#4752c4] px-4 py-3 text-sm font-semibold text-white transition-all">
          <DiscordIcon className="h-4 w-4" />
          Add to Discord →
        </a>
        <div className="relative flex items-center gap-3 py-0.5">
          <div className="flex-1 h-px bg-ink-100" />
          <span className="text-[0.6875rem] text-ink-400 font-medium">once you've authorized</span>
          <div className="flex-1 h-px bg-ink-100" />
        </div>
        <button type="button" onClick={() => fetchGuilds(botToken)} disabled={fetching}
          className="w-full rounded-lg border-2 border-border bg-white hover:bg-surface-muted disabled:opacity-50 px-4 py-2.5 text-sm font-semibold text-ink-700 transition-all flex items-center justify-center gap-2">
          {fetching && <Spinner className="h-3.5 w-3.5 text-ink-400" />}
          {fetching ? 'Fetching your servers…' : "I've added the bot — fetch my channels"}
        </button>
        {fetchError && <p className="text-xs text-red-500 bg-red-50 rounded-lg px-3 py-2">{fetchError}</p>}
      </div>
    )
  }

  // channels step
  return (
    <div className="space-y-5">
      <BackButton onClick={() => (oauthGuildId ? onBack() : setSubStep('invite'))} />
      <div className="space-y-1">
        <p className="text-sm font-semibold text-ink-800">
          {oauthGuildId ? 'Bot added — now pick channels to monitor' : 'Pick channels to monitor'}
        </p>
        <p className="text-xs text-ink-500">
          {oauthGuildId
            ? "Discord won't send any messages here until you select at least one channel."
            : 'Messages posted here become support tickets automatically.'}
        </p>
      </div>
      {fetching && guilds.length === 0 && (
        <div className="flex items-center gap-2.5 rounded-lg border border-brand-100 bg-brand-50 px-4 py-3">
          <Spinner className="h-4 w-4 text-brand-500 shrink-0" />
          <p className="text-xs font-medium text-brand-700">Loading your server's channels…</p>
        </div>
      )}
      {fetchError && <p className="text-xs text-red-500 bg-red-50 rounded-lg px-3 py-2">{fetchError}</p>}
      {guilds.length > 1 && (
        <Field label="Server">
          <select value={selectedGuild} onChange={(e) => { setSelectedGuild(e.target.value); setSelectedChannels(new Set()) }} className={inputCls}>
            <option value="">Select a server…</option>
            {guilds.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
          </select>
        </Field>
      )}
      {activeGuild && (
        <div className="rounded-lg border border-border bg-surface-muted divide-y divide-border max-h-48 overflow-y-auto">
          {activeGuild.channels.length === 0
            ? <p className="px-4 py-3 text-xs text-ink-400">No text channels found in this server.</p>
            : activeGuild.channels.map((ch) => (
              <label key={ch.id} className="flex items-center gap-3 px-4 py-2.5 cursor-pointer hover:bg-white transition-colors">
                <input type="checkbox" checked={selectedChannels.has(ch.id)} onChange={() => toggleChannel(ch.id)}
                  className="rounded border-ink-300 text-brand-600 focus:ring-brand-500" />
                <span className="text-sm text-ink-700"># {ch.name}</span>
              </label>
            ))
          }
        </div>
      )}
      {saveError && <p className="text-xs text-red-500 bg-red-50 rounded-lg px-3 py-2">{saveError}</p>}
      <button type="button" onClick={save} disabled={saving || selectedChannels.size === 0 || !selectedGuild}
        className="w-full rounded-lg bg-[#5865F2] hover:bg-[#4752c4] disabled:opacity-50 px-4 py-3 text-sm font-semibold text-white transition-all">
        {saving ? 'Connecting…' : `Connect ${selectedChannels.size > 0 ? `${selectedChannels.size} channel${selectedChannels.size > 1 ? 's' : ''}` : 'Discord'}`}
      </button>
    </div>
  )
}

export function GitHubFlow({ onDone, onBack, connected }: { onDone: () => void; onBack: () => void; connected?: boolean }) {
  const [connecting, setConnecting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function handleConnect() {
    setConnecting(true)
    setError(null)
    try {
      const res = await fetch('/api/github/install-url?from=onboarding')
      const data = await res.json() as { url?: string; error?: string }
      if (data.url && redirectToProvider(data.url, PROVIDER_HOSTS.github)) return
      setError(data.error ?? 'Failed to get GitHub install URL')
      setConnecting(false)
    } catch {
      setError('Failed to connect to GitHub')
      setConnecting(false)
    }
  }

  // Just returned from installing the GitHub App — every repo it was granted
  // access to is already being watched, so there's nothing left to pick.
  if (connected) {
    return (
      <div className="space-y-5">
        <div className="flex items-center gap-2.5 rounded-lg border border-border bg-surface-muted px-4 py-3">
          <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-green-100">
            <CheckIcon className="h-3.5 w-3.5 text-green-600" />
          </div>
          <p className="text-xs font-medium text-ink-700">GitHub connected — its repos are now watched for Issues and Discussions.</p>
        </div>
        <PrimaryButton type="button" label="Continue →" onClick={onDone} />
      </div>
    )
  }

  return (
    <div className="space-y-5">
      <BackButton onClick={onBack} />
      <div className="space-y-1.5">
        <p className="text-sm font-semibold text-ink-800">Install the answerLoops GitHub App</p>
        <p className="text-xs text-ink-500">Turn Issues and Discussions into tickets — you'll pick which repos to grant access to on GitHub's install screen.</p>
      </div>
      {error && <p className="text-xs text-red-500 bg-red-50 rounded-lg px-3 py-2">{error}</p>}
      <PrimaryButton type="button" pending={connecting} label="Connect GitHub" pendingLabel="Redirecting…" onClick={handleConnect} />
    </div>
  )
}

export function WidgetFlow({ onDone, onBack }: { onDone: () => void; onBack: () => void }) {
  const [token, setToken] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    getWidgetTokenAction()
      .then((result) => {
        if (result.error || !result.token) { setError(result.error ?? 'Failed to load the AI Chat embed code.'); return }
        setToken(result.token)
      })
      .finally(() => setLoading(false))
  }, [])

  const baseUrl = typeof window !== 'undefined' ? window.location.origin : ''
  const embedCode = token ? `<script src="${baseUrl}/widget.js" data-widget-id="${token}"></script>` : ''

  function copyEmbed() {
    if (!embedCode) return
    navigator.clipboard.writeText(embedCode).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    })
  }

  return (
    <div className="space-y-5">
      <BackButton onClick={onBack} />
      <div className="space-y-1.5">
        <p className="text-sm font-semibold text-ink-800">Add AI Chat to your site</p>
        <p className="text-xs text-ink-500">
          Paste this before <code className="text-brand-600">&lt;/body&gt;</code>. You can restrict which domains it loads on later in AI Chat.
        </p>
      </div>
      {loading ? (
        <p className="text-xs text-ink-400">Loading…</p>
      ) : error ? (
        <p className="text-xs text-red-500 bg-red-50 rounded-lg px-3 py-2">{error}</p>
      ) : (
        <div className="relative">
          <pre className="bg-surface-muted border border-border rounded-lg p-3 pr-16 text-xs text-ink-700 font-mono overflow-x-auto whitespace-pre-wrap break-all">{embedCode}</pre>
          <button
            type="button"
            onClick={copyEmbed}
            className="absolute top-2 right-2 rounded px-2 py-1 text-[0.625rem] font-medium bg-white border border-border text-ink-600 hover:bg-surface-muted transition-colors"
          >
            {copied ? '✓ Copied' : 'Copy'}
          </button>
        </div>
      )}
      <PrimaryButton type="button" label="Continue →" onClick={onDone} pending={loading} pendingLabel="Loading…" />
    </div>
  )
}

/** A channel that is connected and receiving: nothing left to set up, so nothing here changes it. */
function ConnectedNote({ name, onDone, onBack }: { name: string; onDone: () => void; onBack: () => void }) {
  return (
    <div className="space-y-5">
      <BackButton onClick={onBack} />
      <div className="flex items-center gap-2.5 rounded-lg border border-border bg-surface-muted px-4 py-3">
        <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-green-100">
          <CheckIcon className="h-3.5 w-3.5 text-green-600" />
        </div>
        <p className="text-xs font-medium text-ink-700">{name} is connected. You can change its channels later in Integrations.</p>
      </div>
      <PrimaryButton type="button" label="Continue →" onClick={onDone} />
    </div>
  )
}

function ConnectStep({ onDone, oauthGuildId, slackConnected, githubConnected, saved, error }: {
  onDone: (channel: ChannelSetup) => void; oauthGuildId?: string; slackConnected?: boolean; githubConnected?: boolean
  /** What the workspace has connected. Saving channels refreshes it. */
  saved: SetupChannels
  /** Why the provider sent the person back without connecting. */
  error: string | null
}) {
  const [platform, setPlatform] = useState<Platform>(
    oauthGuildId ? 'discord' : slackConnected ? 'slack' : githubConnected ? 'github' : null
  )
  // A platform keeps the view it was opened with. Saving Slack channels can
  // come back with a warning, and the refresh that follows must not swap the
  // picker, and the warning with it, for "Slack is connected".
  const [savedAtOpen, setSavedAtOpen] = useState(saved)
  const open = (next: Platform) => { setSavedAtOpen(saved); setPlatform(next) }
  const anyConnected = saved.github === 'connected' || saved.slack === 'connected' || saved.discord === 'connected'
  const badge = (state: SetupChannels['github']) =>
    state === 'connected' ? 'Connected' : state === 'needs_channels' ? 'Pick channels' : '1-click'

  return (
    <div className="space-y-6">
      <div className="space-y-1.5">
        <h2 className="text-xl font-bold text-ink-900">Connect your community</h2>
        <p className="text-sm text-ink-500">Choose where your community lives. You can change this later in Integrations.</p>
      </div>

      {platform === null && (
        <>
          {error && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700">{error}</p>}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <PlatformCard
              icon={<DiscordIcon className="h-7 w-7 text-[#5865F2]" />}
              label="Discord"
              badge={badge(saved.discord)}
              bg="hover:bg-brand-50/60 bg-white"
              borderColor="border-border hover:border-[#5865F2]/50"
              onClick={() => open('discord')}
            />
            <PlatformCard
              icon={<SlackIcon className="h-7 w-7 text-[#4A154B]" />}
              label="Slack"
              badge={badge(saved.slack)}
              bg="hover:bg-purple-50/60 bg-white"
              borderColor="border-border hover:border-purple-400/50"
              onClick={() => open('slack')}
            />
            <PlatformCard
              icon={<GitHubIcon className="h-7 w-7 text-ink-900" />}
              label="GitHub"
              badge={badge(saved.github)}
              bg="hover:bg-surface-muted bg-white"
              borderColor="border-border hover:border-ink-400/50"
              onClick={() => open('github')}
            />
            <PlatformCard
              icon={<WidgetIcon className="h-7 w-7 text-brand-500" />}
              label="AI Chat"
              bg="hover:bg-brand-50/60 bg-white"
              borderColor="border-border hover:border-brand-400/50"
              onClick={() => open('widget')}
            />
          </div>
          {anyConnected ? (
            <PrimaryButton type="button" label="Continue →" onClick={() => onDone('support')} />
          ) : (
            <button type="button" onClick={() => onDone(null)} className="w-full text-center text-xs text-ink-400 hover:text-ink-600 transition-colors pt-1">
              Skip for now — connect later in Integrations
            </button>
          )}
        </>
      )}

      {/* A picker opens with nothing ticked and saves what is ticked, so it is
          never shown for a channel list that is already saved. */}
      {platform === 'discord' && (savedAtOpen.discord === 'connected' && !oauthGuildId
        ? <ConnectedNote name="Discord" onDone={() => onDone('support')} onBack={() => setPlatform(null)} />
        : <DiscordFlow onDone={() => onDone('support')} onBack={() => setPlatform(null)} oauthGuildId={oauthGuildId ?? savedAtOpen.discordGuildId ?? undefined} />
      )}

      {platform === 'github' && (
        <GitHubFlow onDone={() => onDone('support')} onBack={() => setPlatform(null)} connected={githubConnected || saved.github === 'connected'} />
      )}

      {platform === 'widget' && (
        <WidgetFlow onDone={() => onDone('widget')} onBack={() => setPlatform(null)} />
      )}

      {platform === 'slack' && (savedAtOpen.slack === 'connected'
        ? <ConnectedNote name="Slack" onDone={() => onDone('support')} onBack={() => setPlatform(null)} />
        : <SlackFlow onDone={() => onDone('support')} onSkip={() => onDone(anyConnected ? 'support' : null)} onBack={() => setPlatform(null)} slackConnected={slackConnected || savedAtOpen.slack === 'needs_channels'} />
      )}
    </div>
  )
}

export function SlackFlow({ onDone, onSkip, onBack, slackConnected }: { onDone: () => void; onSkip: () => void; onBack: () => void; slackConnected?: boolean }) {
  const [connecting, setConnecting] = useState(false)
  const [connectError, setConnectError] = useState<string | null>(null)
  const [channels, setChannels] = useState<{ id: string; name: string }[]>([])
  const [selectedChannels, setSelectedChannels] = useState<Set<string>>(new Set())
  // Already loading on the first render when we just returned from OAuth (the
  // effect below starts that request).
  const [loadingChannels, setLoadingChannels] = useState(!!slackConnected)
  const [fetchError, setFetchError] = useState('')
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [saveWarning, setSaveWarning] = useState('')

  // Just returned from 1-click Slack OAuth — workspace is authorized but no
  // channels are monitored yet. Land straight on the channel picker (same
  // endpoint Settings uses) instead of silently completing with zero
  // channels ingesting anything.
  useEffect(() => {
    if (!slackConnected) return
    fetch('/api/slack/channels')
      .then((r) => r.json())
      .then((data: { id: string; name: string }[] | { error: string }) => {
        if (Array.isArray(data)) setChannels(data)
        else setFetchError(data.error ?? 'Could not load channel list.')
      })
      .catch(() => setFetchError('Failed to reach Slack — check your internet connection.'))
      .finally(() => setLoadingChannels(false))
  }, [slackConnected])

  async function handleAddToSlack() {
    setConnecting(true)
    setConnectError(null)
    try {
      const res = await fetch('/api/slack/install?from=onboarding')
      const data = await res.json() as { url?: string; error?: string }
      if (data.url && redirectToProvider(data.url, PROVIDER_HOSTS.slack)) return
      setConnectError(data.error ?? 'Failed to get Slack install URL')
      setConnecting(false)
    } catch {
      setConnectError('Failed to connect to Slack')
      setConnecting(false)
    }
  }

  function toggleChannel(id: string) {
    setSelectedChannels((prev) => {
      const next = new Set(prev); next.has(id) ? next.delete(id) : next.add(id); return next
    })
  }

  async function save() {
    if (selectedChannels.size === 0) return
    setSaving(true); setSaveError(''); setSaveWarning('')
    const fd = new FormData()
    fd.set('channelIds', [...selectedChannels].join(','))
    const result = await saveSlackChannelsAction(null, fd)
    if (result?.error) { setSaveError(result.error); setSaving(false); return }
    // The selection is saved, but the bot can't hear every channel yet. Stay on
    // this step so that gets read.
    if (result?.warning) { setSaveWarning(result.warning); setSaving(false); return }
    onDone()
  }

  if (!slackConnected) {
    return (
      <div className="space-y-4">
        <BackButton onClick={onBack} />
        <div className="rounded-lg border border-purple-100 bg-purple-50 px-4 py-3 space-y-1.5">
          <div className="flex items-center gap-2">
            <SlackIcon className="h-4 w-4 text-[#4A154B]" />
            <p className="text-sm font-semibold text-purple-900">Connect Slack in one click</p>
          </div>
          <p className="text-xs text-purple-700">
            Click below to authorize answerLoops in your Slack workspace. You&apos;ll pick which channels to monitor after connecting.
          </p>
        </div>
        {connectError && (
          <p className="text-xs text-red-500 bg-red-50 rounded-lg px-3 py-2">{connectError}</p>
        )}
        <PrimaryButton
          type="button"
          pending={connecting}
          label="Add to Slack"
          pendingLabel="Redirecting to Slack…"
          color="slack"
          onClick={handleAddToSlack}
        />
        <button type="button" onClick={onSkip} className="w-full text-center text-xs text-ink-400 hover:text-ink-600 transition-colors pt-1">
          Skip — I&apos;ll connect Slack in Integrations
        </button>
      </div>
    )
  }

  // Channel picker — workspace authorized, nothing monitored yet. No "back"
  // affordance here: the workspace is already connected server-side, so
  // there's nothing to undo by going back to the platform picker.
  return (
    <div className="space-y-5">
      <div className="space-y-1">
        <p className="text-sm font-semibold text-ink-800">Workspace connected — now pick channels to monitor</p>
        <p className="text-xs text-ink-500">Slack won&apos;t send any messages here until you select at least one channel.</p>
      </div>
      {loadingChannels && (
        <div className="flex items-center gap-2.5 rounded-lg border border-purple-100 bg-purple-50 px-4 py-3">
          <Spinner className="h-4 w-4 text-purple-500 shrink-0" />
          <p className="text-xs font-medium text-purple-700">Loading your workspace&apos;s channels…</p>
        </div>
      )}
      {fetchError && <p className="text-xs text-red-500 bg-red-50 rounded-lg px-3 py-2">{fetchError}</p>}
      {channels.length > 0 && (
        <div className="rounded-lg border border-border bg-surface-muted divide-y divide-border max-h-48 overflow-y-auto">
          {channels.map((ch) => (
            <label key={ch.id} className="flex items-center gap-3 px-4 py-2.5 cursor-pointer hover:bg-white transition-colors">
              <input type="checkbox" checked={selectedChannels.has(ch.id)} onChange={() => toggleChannel(ch.id)}
                className="rounded border-ink-300 text-brand-600 focus:ring-brand-500" />
              <span className="text-sm text-ink-700"># {ch.name}</span>
            </label>
          ))}
        </div>
      )}
      {saveError && <p className="text-xs text-red-500 bg-red-50 rounded-lg px-3 py-2">{saveError}</p>}
      {saveWarning && (
        <div role="status" className="text-xs text-amber-800 bg-amber-50 rounded-lg px-3 py-2 space-y-1 break-words">
          <p className="font-medium">Your channels are saved.</p>
          <p>{saveWarning}</p>
        </div>
      )}
      <button type="button" onClick={save} disabled={saving || selectedChannels.size === 0}
        className="w-full rounded-lg bg-[#4A154B] hover:bg-[#3d1040] disabled:opacity-50 px-4 py-3 text-sm font-semibold text-white transition-all">
        {saving ? 'Connecting…' : saveWarning ? 'Save again' : `Connect ${selectedChannels.size > 0 ? `${selectedChannels.size} channel${selectedChannels.size > 1 ? 's' : ''}` : 'channels'}`}
      </button>
      <button type="button" onClick={saveWarning ? onDone : onSkip} disabled={saving} className="w-full text-center text-xs text-ink-400 hover:text-ink-600 transition-colors">
        {saveWarning ? 'Continue' : <>Skip — I&apos;ll pick channels later in Integrations</>}
      </button>
    </div>
  )
}


// ── Step 3: Seed KB ────────────────────────────────────────────────────────────

type SeedMode = 'choose' | 'file' | 'url'

/**
 * What the knowledge base already holds, however it got there. Shown above the
 * ways to add a source; nothing for an empty workspace.
 */
function KnowledgeStatus({ readiness }: { readiness: Exclude<KnowledgeReadiness, { state: 'ready' | 'empty' }> }) {
  const { finishSetup, loading, error } = useFinishSetup()
  const from = readiness.state !== 'not_usable' && readiness.source ? ` from ${readiness.source}` : ''
  const importing = readiness.state === 'importing'
  return (
    <div className={`space-y-2 rounded-lg border px-4 py-3 ${importing ? 'border-brand-100 bg-brand-50' : 'border-amber-200 bg-amber-50'}`}>
      <div role="status" className={`flex items-start gap-2.5 text-xs ${importing ? 'text-brand-700' : 'text-amber-800'}`}>
        {importing && <Spinner className="mt-0.5 h-4 w-4 shrink-0 text-brand-500" />}
        <div className="min-w-0 space-y-1">
          <p className="break-words font-medium">
            {readiness.state === 'importing' && `Importing${from}${readiness.total > 0 ? ` (${Math.min(readiness.progress, readiness.total)}/${readiness.total})` : ''}`}
            {readiness.state === 'failed' && `The import${from} didn’t finish`}
            {readiness.state === 'not_usable' && 'Nothing here can be used in answers yet'}
          </p>
          <p className="break-words">
            {readiness.state === 'importing' && 'It runs in the background, so you can keep going.'}
            {readiness.state === 'failed' && (readiness.detail ?? 'See what happened in Knowledge Base, or add another source.')}
            {readiness.state === 'not_usable' && 'Your last import found no content, or its articles still need to be published. Check them in Knowledge Base, or add another source.'}
          </p>
        </div>
      </div>
      {error && <p role="alert" className="text-xs text-red-700">{error}</p>}
      {/* The dashboard is closed until setup is finished, so this finishes it on the way. */}
      <button type="button" disabled={loading} onClick={() => finishSetup('/kb')}
        className="text-left text-xs font-semibold text-[#082e50] underline underline-offset-2 disabled:opacity-60">
        Finish setup and open Knowledge Base
      </button>
    </div>
  )
}

export function SeedStep({ onDone, onImportQueued, readiness = null, checking = false }: {
  onDone: (knowledge: KnowledgeSetup) => void
  /** A site import was started, so there is something new to read. */
  onImportQueued?: () => void
  /** What the workspace already holds; null when it could not be read. */
  readiness?: KnowledgeReadiness | null
  /** The first read is still on its way. */
  checking?: boolean
}) {
  const [mode, setMode] = useState<SeedMode>('choose')
  const [addingMore, setAddingMore] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [uploadResult, setUploadResult] = useState<{ error?: string; created?: number; filename?: string } | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const [urlMode, setUrlMode] = useState<'page' | 'site'>('site')
  // Cleared by Back, so the form can be used for another address.
  const [siteQueued, setSiteQueued] = useState(false)

  const [urlResult, urlAction, urlPending] = useActionState<IngestUrlResult, FormData>(
    async (prev, fd) => {
      const r = await ingestUrlAction(prev, fd)
      // A website import runs in the background: stay long enough to say so, and let the person continue.
      if (!r.error && !r.queued) onDone(r.created ? 'added' : null)
      if (!r.error && r.queued) { setSiteQueued(true); onImportQueued?.() }
      return r
    },
    {}
  )

  const uploadFile = useCallback(async (file: File) => {
    setUploading(true); setUploadResult(null)
    const fd = new FormData(); fd.append('file', file)
    try {
      const res = await fetch('/api/kb/upload', { method: 'POST', body: fd })
      const data = await res.json() as { error?: string; created?: number; filename?: string }
      setUploadResult(data)
      if (!data.error) setTimeout(() => onDone(data.created ? 'added' : null), 1200)
    } catch {
      setUploadResult({ error: 'Upload failed. Try again.' })
    } finally {
      setUploading(false)
    }
  }, [onDone])

  function onDrop(e: React.DragEvent) {
    e.preventDefault()
    const file = e.dataTransfer.files[0]
    if (file) uploadFile(file)
  }

  const ready = readiness?.state === 'ready'
  const importing = readiness?.state === 'importing'

  if (mode === 'choose' && checking) {
    return (
      <div role="status" className="flex items-center justify-center gap-2.5 py-10 text-sm text-ink-500">
        <Spinner className="h-4 w-4 text-brand-500" />
        Checking your knowledge base…
      </div>
    )
  }

  if (mode === 'choose' && !addingMore && ready) {
    return (
      <div className="space-y-6">
        <div role="status" className="space-y-1.5">
          <h2 className="text-xl font-bold text-ink-900">Your knowledge is ready</h2>
          <p className="text-sm text-ink-500">answerLoops can already answer from your knowledge base, so there is nothing you need to add.</p>
        </div>
        <PrimaryButton type="button" label="Continue →" onClick={() => onDone('ready')} />
        <button type="button" onClick={() => setAddingMore(true)}
          className="min-h-11 w-full rounded-lg text-sm font-medium text-ink-600 hover:text-ink-900">
          Add another source
        </button>
      </div>
    )
  }

  return (
    <div className="space-y-6">
      <div className="space-y-1.5">
        <h2 className="text-xl font-bold text-ink-900">{ready ? 'Add another source' : 'Seed your knowledge base'}</h2>
        <p className="text-sm text-ink-500">Give the AI {ready ? 'more' : 'something'} to work from before any tickets arrive.</p>
      </div>

      {mode === 'choose' && readiness && readiness.state !== 'ready' && readiness.state !== 'empty' && (
        <KnowledgeStatus readiness={readiness} />
      )}
      {mode === 'choose' && importing && (
        <PrimaryButton type="button" label="Continue →" onClick={() => onDone('importing')} />
      )}

      {mode === 'choose' && (
        <div className="space-y-3">
          {importing && <p className="text-xs font-semibold text-ink-500">Or add another source</p>}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <button onClick={() => setMode('file')}
              className="flex flex-col items-center gap-2.5 rounded-2xl border-2 border-border bg-white p-5 text-sm font-semibold text-ink-700 transition-all hover:border-brand-300 hover:bg-brand-50/40 hover:shadow-md">
              <svg className="h-7 w-7 text-brand-500" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
                <path d="M12 16V8m0 0l-3 3m3-3l3 3M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1" strokeLinecap="round" strokeLinejoin="round"/>
              </svg>
              Upload file
              <span className="text-[0.625rem] font-normal text-ink-400">PDF · DOCX · MD · TXT · CSV</span>
            </button>
            <button onClick={() => setMode('url')}
              className="flex flex-col items-center gap-2.5 rounded-2xl border-2 border-border bg-white p-5 text-sm font-semibold text-ink-700 transition-all hover:border-brand-300 hover:bg-brand-50/40 hover:shadow-md">
              <svg className="h-7 w-7 text-brand-500" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
                <path d="M13.828 10.172a4 4 0 00-5.656 0l-4 4a4 4 0 105.656 5.656l1.102-1.101m-.758-4.899a4 4 0 005.656 0l4-4a4 4 0 00-5.656-5.656l-1.1 1.1" strokeLinecap="round" strokeLinejoin="round"/>
              </svg>
              Crawl a URL
              <span className="text-[0.625rem] font-normal text-ink-400">Docs site · Wiki · Blog</span>
            </button>
          </div>
          {/* With an import running, Continue above already moves on. */}
          {!importing && (
            <button type="button" onClick={() => onDone(ready ? 'ready' : null)}
              className="w-full text-center text-xs text-ink-400 hover:text-ink-600 transition-colors pt-1">
              {ready ? 'Continue without adding more' : 'Skip for now — add content later in the KB page'}
            </button>
          )}
        </div>
      )}

      {mode === 'file' && (
        <div className="space-y-4">
          <BackButton onClick={() => setMode('choose')} />
          <div onDragOver={(e) => e.preventDefault()} onDrop={onDrop}
            onClick={() => !uploading && inputRef.current?.click()}
            className={`flex flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed px-6 py-10 cursor-pointer transition-colors ${
              uploading ? 'pointer-events-none opacity-60 border-border' : 'border-border hover:border-brand-300 hover:bg-brand-50/30'
            }`}>
            <input ref={inputRef} type="file" accept=".pdf,.docx,.md,.txt,.csv" className="hidden"
              onChange={(e) => { const f = e.target.files?.[0]; if (f) uploadFile(f); e.target.value = '' }} />
            {uploading ? (
              <><Spinner className="h-6 w-6 text-brand-500" />
              <p className="text-sm font-medium text-brand-700">Parsing and embedding…</p>
              <p className="text-xs text-brand-500">May take 15–60 s for large files.</p></>
            ) : uploadResult?.created != null ? (
              <><div className="flex h-10 w-10 items-center justify-center rounded-full bg-green-100">
                <CheckIcon className="h-5 w-5 text-green-600" />
              </div>
              <p className="text-sm font-medium text-green-700">{uploadResult.created} chunks added from {uploadResult.filename}</p>
              {/* A partial upload carries an error explaining why it stopped; stay here so it can be read. */}
              {!uploadResult.error && <p className="text-xs text-green-500">Continuing…</p>}</>
            ) : (
              <><svg className="h-6 w-6 text-ink-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
                <path d="M12 16V8m0 0l-3 3m3-3l3 3M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1" strokeLinecap="round" strokeLinejoin="round"/>
              </svg>
              <p className="text-sm text-ink-600"><span className="font-semibold text-brand-600">Click to upload</span> or drag and drop</p>
              <p className="text-xs text-ink-400">PDF · DOCX · MD · TXT · CSV up to 10 MB</p></>
            )}
          </div>
          {uploadResult?.error && <p className="text-xs text-red-500 bg-red-50 rounded-lg px-3 py-2">{uploadResult.error}</p>}
          {uploadResult?.error && !!uploadResult.created && (
            <PrimaryButton type="button" label="Continue →" onClick={() => onDone('added')} />
          )}
        </div>
      )}

      {mode === 'url' && (
        <div className="space-y-4">
          <BackButton onClick={() => { setMode('choose'); setSiteQueued(false) }} />
          <form action={urlAction} className="space-y-4">
            <div className="flex flex-wrap gap-4">
              <label className="flex items-center gap-2 py-1.5 text-sm text-ink-700 cursor-pointer">
                <input type="radio" name="mode" value="site" checked={urlMode === 'site'} onChange={() => setUrlMode('site')} disabled={urlPending} />
                Entire site
              </label>
              <label className="flex items-center gap-2 py-1.5 text-sm text-ink-700 cursor-pointer">
                <input type="radio" name="mode" value="page" checked={urlMode === 'page'} onChange={() => setUrlMode('page')} disabled={urlPending} />
                Single page
              </label>
            </div>
            <Field label="Docs URL" hint={urlMode === 'site'
              ? 'Imports every page under this address. It runs in the background, so you can keep going.'
              : 'Paste a public docs page. We\'ll read and embed its content.'}>
              <input name="url" type="url" required disabled={urlPending}
                placeholder="https://docs.yourproduct.com" className={inputCls} />
            </Field>
            {urlPending && (
              <div className="flex items-center gap-2.5 rounded-lg border border-brand-100 bg-brand-50 px-4 py-3">
                <Spinner className="h-4 w-4 text-brand-500 shrink-0" />
                <p className="text-xs font-medium text-brand-700">
                  {urlMode === 'site' ? 'Starting the import…' : 'Reading and embedding — this can take up to 60 s…'}
                </p>
              </div>
            )}
            {urlResult.error && <p className="break-words text-xs text-red-500 bg-red-50 rounded-lg px-3 py-2">{urlResult.error}</p>}
            {urlResult.created != null && !urlResult.error && (
              <div className="flex items-center gap-2.5 rounded-lg border border-green-100 bg-green-50 px-4 py-3">
                <CheckIcon className="h-4 w-4 text-green-600 shrink-0" />
                <p className="text-xs font-medium text-green-700">{urlResult.created} articles added.</p>
              </div>
            )}
            {siteQueued && (
              <div className="flex items-center gap-2.5 rounded-lg border border-green-100 bg-green-50 px-4 py-3">
                <CheckIcon className="h-4 w-4 text-green-600 shrink-0" />
                <p className="text-xs font-medium text-green-700">Importing in the background. You can keep going.</p>
              </div>
            )}
            {siteQueued
              ? <PrimaryButton type="button" label="Continue →" onClick={() => onDone('importing')} />
              : <PrimaryButton pending={urlPending} label="Import URL" pendingLabel="Importing…" />}
          </form>
        </div>
      )}
    </div>
  )
}

// ── Step 4: Done ───────────────────────────────────────────────────────────────

/**
 * What the last step goes by: the latest read, so an import that ends while
 * the person is there is no longer called running. A source they just added
 * counts as added, and without a read their own choice stands.
 */
function latestKnowledge(chosen: KnowledgeSetup, readiness: KnowledgeReadiness | null): KnowledgeSetup {
  if (chosen === 'added' || !readiness) return chosen
  return readiness.state === 'not_usable' || readiness.state === 'empty' ? null : readiness.state
}

function getNextStep(channel: ChannelSetup, knowledge: KnowledgeSetup) {
  // Knowledge that was there before setup can be tried right away, with or without a channel.
  if (knowledge === 'ready') {
    return {
      label: 'Try a question',
      href: '/ai-chat',
      description: 'Your knowledge is ready. Ask something your customers would and see what the assistant answers.',
    }
  }
  if (!channel) {
    return {
      label: 'Connect a channel',
      href: '/integrations',
      description: 'Choose where you want answerLoops to pick up customer conversations.',
    }
  }
  if (knowledge === 'importing') {
    return {
      label: 'Check your import',
      href: '/kb',
      description: 'Your knowledge base import is running in the background. See its progress before testing an answer.',
    }
  }
  if (knowledge === 'failed') {
    return {
      label: 'Check your import',
      href: '/kb',
      description: 'Your last import didn’t finish. See what happened in Knowledge Base, or add another source there.',
    }
  }
  if (!knowledge) {
    return {
      label: 'Add an answer source',
      href: '/kb',
      description: 'Import your docs or write an answer so the assistant has reliable information to draw from.',
    }
  }
  if (channel === 'widget') {
    return {
      label: 'Preview AI Chat',
      href: '/ai-chat',
      description: 'Try a question in the preview before adding the chat to your website.',
    }
  }
  return {
    label: 'Open Tickets',
    href: '/tickets',
    description: 'Check that a question from your connected channel appears in Tickets. This is where your team reviews drafts and replies.',
  }
}

/** Saves that setup is done, then opens a page. Every other dashboard page sends the person back here until it is saved. */
function useFinishSetup() {
  const router = useRouter()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function finishSetup(destination: string) {
    setLoading(true)
    setError(null)
    try {
      const result = await completeOnboardingAction()
      if (result?.error) {
        setError(result.error)
        setLoading(false)
        return
      }
      router.push(destination)
    } catch {
      setError('Couldn’t finish setup. Try again.')
      setLoading(false)
    }
  }

  return { finishSetup, loading, error }
}

export function DoneStep({ channel, knowledge }: { channel: ChannelSetup; knowledge: KnowledgeSetup }) {
  const { finishSetup, loading, error } = useFinishSetup()
  const nextStep = getNextStep(channel, knowledge)

  return (
    <div className="space-y-5">
      <div className="space-y-2">
        <h2 className="text-xl font-bold text-ink-900">Your next step</h2>
        <p className="text-sm text-ink-600">{nextStep.description}</p>
      </div>
      {error && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700">{error}</p>}
      <PrimaryButton
        type="button"
        label={nextStep.label}
        pendingLabel="Finishing setup…"
        pending={loading}
        onClick={() => finishSetup(nextStep.href)}
      />
      <button
        type="button"
        onClick={() => finishSetup('/dashboard')}
        disabled={loading}
        className="min-h-11 w-full rounded-lg text-sm font-medium text-ink-600 hover:text-ink-900 disabled:opacity-60"
      >
        Go to dashboard
      </button>
    </div>
  )
}

// ── Shell ──────────────────────────────────────────────────────────────────────

const STEPS: { key: SetupStep; label: string }[] = [
  { key: 'name',    label: 'Workspace' },
  { key: 'connect', label: 'Connect' },
  { key: 'seed',    label: 'Seed KB' },
  { key: 'done',    label: 'Next step' },
]

export default function OnboardingWizard({ initialName, savedChannels = NO_SETUP_CHANNELS }: { initialName: string; savedChannels?: SetupChannels }) {
  const searchParams = useSearchParams()
  // Coming back from an OAuth install is a full page load, so the return flags
  // are read once as initial state. After Discord/Slack/GitHub authorizes us,
  // land on the Connect step (channel picker for Discord and Slack, the
  // confirmation for GitHub) instead of skipping straight to Seed KB, or
  // messages posted before the user finds Settings -> Integrations would
  // silently never become tickets.
  const returnedFromDiscord = searchParams.get('discord_connected') === '1'
  const returnedFromSlack = searchParams.get('slack_connected') === '1'
  const returnedFromGithub = searchParams.get('github_connected') === '1'
  const returnedFromOAuth = returnedFromDiscord || returnedFromSlack || returnedFromGithub

  const [connectError] = useState(() => connectErrorMessage(searchParams))

  const [step, setStep] = useState<SetupStep>(() =>
    returnedFromOAuth || connectError ? 'connect' : parseSetupStep(searchParams.get('step')),
  )
  const [channel, setChannel] = useState<ChannelSetup>(() =>
    searchParams.get('channel') === 'widget' ? 'widget'
    : savedChannels.github === 'connected' || savedChannels.slack === 'connected' || savedChannels.discord === 'connected' ? 'support' : null,
  )
  const [knowledge, setKnowledge] = useState<KnowledgeSetup>(null)
  const [discordOAuthGuildId] = useState<string | undefined>(() =>
    returnedFromDiscord ? (searchParams.get('guild_id') ?? undefined) : undefined,
  )
  const [slackConnected] = useState(returnedFromSlack)
  const [githubConnected] = useState(returnedFromGithub)

  // Keep the step in the address, so a refresh comes back to it, and take the
  // OAuth return params out, so a refresh doesn't act on them again. What was
  // connected is read from the server on the way in.
  useEffect(() => {
    const url = new URL(window.location.href)
    for (const param of ['discord_connected', 'guild_id', 'slack_connected', 'slack_team', 'github_connected', 'discord_error', 'slack_error', 'github_error']) {
      url.searchParams.delete(param)
    }
    if (step === 'name') url.searchParams.delete('step')
    else url.searchParams.set('step', step)
    // AI Chat needs no connection, so nothing on the server says it was chosen.
    if (channel === 'widget') url.searchParams.set('channel', channel)
    else url.searchParams.delete('channel')
    if (url.toString() !== window.location.href) window.history.replaceState(null, '', url.toString())
  }, [step, channel])

  const { readiness, checking, importQueued } = useKnowledgeReadiness(step === 'seed' || step === 'done' ? step : null)

  const stepIndex = STEPS.findIndex((s) => s.key === step)

  function advance(from: SetupStep) {
    const next = STEPS[STEPS.findIndex((s) => s.key === from) + 1]
    if (next) setStep(next.key)
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-[#f5f5f3] px-4">
      <div className="w-full max-w-md">
        <div className="rounded-lg border border-border bg-surface px-8 py-10">
          {/* Header */}
          <div className="mb-8">
            <div className="flex justify-center mb-7">
              <Logo width={120} />
            </div>

            {/* Progress stepper */}
            <div className="flex items-center">
              {STEPS.map(({ key, label }, i) => (
                <div key={key} className="flex items-center flex-1 last:flex-none">
                  <div className="flex flex-col items-center gap-1.5 w-0 min-w-0 flex-1 last:w-auto last:flex-none">
                    <div className={`flex h-7 w-7 sm:h-8 sm:w-8 items-center justify-center rounded-full text-xs font-bold transition-all shrink-0 ${
                      i < stepIndex
                        ? 'bg-[#082e50] text-white shadow-md shadow-[#082e50]/30'
                        : i === stepIndex
                        ? 'border-2 border-[#082e50] text-[#082e50] bg-white'
                        : 'border-2 border-border text-ink-300 bg-white'
                    }`}>
                      {i < stepIndex ? <CheckIcon className="h-4 w-4" /> : i + 1}
                    </div>
                    <span className={`text-[0.5625rem] sm:text-[0.625rem] font-semibold text-center leading-tight tracking-wide ${i === stepIndex ? 'text-[#082e50]' : 'text-ink-400'}`}>{label}</span>
                  </div>
                  {i < STEPS.length - 1 && (
                    <div className={`flex-1 h-0.5 mx-1 sm:mx-1.5 mb-5 rounded-full transition-colors ${i < stepIndex ? 'bg-[#082e50]' : 'bg-ink-200'}`} />
                  )}
                </div>
              ))}
            </div>
          </div>

          {/* Step content */}
          {step === 'name' && <NameStep initialName={initialName} onDone={() => advance('name')} />}
          {step === 'connect' && (
            <ConnectStep
              onDone={(selectedChannel) => { setChannel(selectedChannel); advance('connect') }}
              oauthGuildId={discordOAuthGuildId}
              slackConnected={slackConnected}
              githubConnected={githubConnected}
              saved={savedChannels}
              error={connectError}
            />
          )}
          {step === 'seed' && (
            <SeedStep
              // Adding a source to knowledge that was already ready leaves it ready.
              onDone={(selectedKnowledge) => { setKnowledge(readiness?.state === 'ready' ? 'ready' : selectedKnowledge); advance('seed') }}
              onImportQueued={importQueued}
              readiness={readiness}
              checking={checking}
            />
          )}
          {step === 'done' && <DoneStep channel={channel} knowledge={latestKnowledge(knowledge, readiness)} />}
        </div>
      </div>
    </div>
  )
}
