'use client'

import { useEffect, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { DiscordIntegrationCard } from '@/components/settings/discord'
import { SlackIntegrationCard } from '@/components/settings/slack'
import { GoogleChatIntegrationCard } from '@/components/settings/googlechat'
import { TelegramIntegrationCard } from '@/components/settings/telegram'
import { DiscourseIntegrationCard } from '@/components/settings/discourse'
import { CircleIntegrationCard } from '@/components/settings/circle'
import { EmailIntegrationCard, fetchEmailSetup } from '@/components/settings/email'
import { GitHubIntegrationCard } from '@/components/settings/github'
import { NotionIntegrationCard } from '@/components/settings/notion'
import { INTEGRATIONS, IntegrationsOverview, isIntegrationId, type IntegrationId, type StatusMap } from './overview'
import { Page, PageHeader } from '@/components/dashboard/page-shell'

// Maps an integration id to the `platform` value stored on the integrations
// table. These diverge for Google Chat (the id uses a hyphen, the DB value an
// underscore). GitHub and Notion are not here: GitHub's state is per-repo and
// Notion has its own connection, so each is fetched separately.
const PLATFORM: Partial<Record<IntegrationId, string>> = {
  discord: 'discord',
  slack: 'slack',
  'google-chat': 'google_chat',
  telegram: 'telegram',
  discourse: 'discourse',
  circle: 'circle',
  email: 'email',
}

// Platforms whose connected state can be "manual review": the automatic-answers
// switch is off, so answers wait for approval.
const HAS_REVIEW_STATE = new Set<IntegrationId>(['discord', 'slack', 'google-chat', 'telegram', 'discourse', 'circle', 'email'])

interface IntegrationRow {
  platform: string
  enabled: number
  team_id: string | null
  auto_deflect_enabled: number
}

export default function IntegrationsPage() {
  const searchParams = useSearchParams()
  const tabParam = searchParams.get('tab')
  const active = isIntegrationId(tabParam) ? tabParam : null
  const [statuses, setStatuses] = useState<StatusMap>({})

  // One fetch per source (not per card), so the overview can show every
  // integration's state before anyone opens one.
  // Refetched whenever the overview is shown again, so a card's changes (a
  // mailbox connected or removed, say) show up when someone goes back to it.
  const onOverview = active === null
  useEffect(() => {
    if (!onOverview) return
    let cancelled = false
    const merge = (patch: StatusMap) => { if (!cancelled) setStatuses((prev) => ({ ...prev, ...patch })) }
    const unknown = (ids: IntegrationId[]): StatusMap =>
      Object.fromEntries(ids.map((id) => [id, { connected: null, manualReview: false }]))

    fetch('/api/integrations')
      .then((res) => {
        if (!res.ok) throw new Error('Could not load connection status')
        return res.json()
      })
      .then((rows: IntegrationRow[]) => {
        const patch: StatusMap = {}
        for (const [id, platform] of Object.entries(PLATFORM) as [IntegrationId, string][]) {
          const row = Array.isArray(rows) ? rows.find((r) => r.platform === platform) : undefined
          // A row can exist (a half-finished Google Chat pairing, say) without
          // the integration being connected, so match each card's own check:
          // enabled, plus a team id for the platforms that need one.
          const needsTeam = platform === 'google_chat' || platform === 'discourse' || platform === 'circle'
          const connected = row != null && row.enabled === 1 && (!needsTeam || !!row.team_id)
          patch[id] = { connected, manualReview: connected && HAS_REVIEW_STATE.has(id) && row.auto_deflect_enabled !== 1 }
        }
        merge(patch)

        // Turning the email channel on is not the same as mail being able to
        // flow: customer email only arrives through a verified domain, which
        // is what the Email card itself checks before it says Connected. A
        // connected mailbox only sends replies.
        if (patch.email?.connected) {
          fetchEmailSetup().then(({ receiving }) => {
            if (!receiving) merge({ email: { connected: false, manualReview: false } })
          })
        }
      })
      .catch(() => merge(unknown(Object.keys(PLATFORM) as IntegrationId[])))

    fetch('/api/github/repos')
      .then((res) => {
        if (!res.ok) throw new Error('Could not load connection status')
        return res.json()
      })
      .then((repos: { auto_deflect_enabled: number }[]) => {
        const list = Array.isArray(repos) ? repos : []
        merge({ github: { connected: list.length > 0, manualReview: list.length > 0 && !list.some((r) => r.auto_deflect_enabled === 1) } })
      })
      .catch(() => merge(unknown(['github'])))

    fetch('/api/notion')
      .then((res) => {
        if (!res.ok) throw new Error('Could not load connection status')
        return res.json()
      })
      .then((body: { connection?: unknown }) => merge({ notion: { connected: !!body?.connection, manualReview: false } }))
      .catch(() => merge(unknown(['notion'])))

    return () => { cancelled = true }
  }, [onOverview])

  const activeInfo = INTEGRATIONS.find((i) => i.id === active)

  return (
    <Page>
      <PageHeader
        back={activeInfo ? { href: '/integrations', label: 'All integrations' } : undefined}
        title={activeInfo ? activeInfo.label : 'Integrations'}
        description={activeInfo ? activeInfo.description : 'Connect the channels and services this workspace answers questions in.'}
      />

      {!active && <IntegrationsOverview statuses={statuses} />}

      {active === 'discord' && <DiscordIntegrationCard />}
      {active === 'slack' && <SlackIntegrationCard />}
      {active === 'google-chat' && <GoogleChatIntegrationCard />}
      {active === 'telegram' && <TelegramIntegrationCard />}
      {active === 'discourse' && <DiscourseIntegrationCard />}
      {active === 'circle' && <CircleIntegrationCard />}
      {active === 'email' && <EmailIntegrationCard />}
      {active === 'github' && <GitHubIntegrationCard />}
      {active === 'notion' && <NotionIntegrationCard />}
    </Page>
  )
}
