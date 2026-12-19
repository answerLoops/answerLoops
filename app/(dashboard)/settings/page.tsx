'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { useSearchParams, useRouter } from 'next/navigation'
import type { SLAConfig } from '@/types'
import { GeneralSection } from '@/components/settings/general'
import { TeamSection } from '@/components/settings/team'
import { AIModelSection } from '@/components/settings/ai-model'
import { ApiKeysSection } from '@/components/settings/api-keys'
import { DangerZoneSection } from '@/components/settings/danger-zone'
import { SourceSupportSection } from '@/components/settings/source-support'
import { KbPageTitlesSection } from '@/components/settings/kb-page-titles'
import { Page, PageHeader } from '@/components/dashboard/page-shell'

const TABS = [
  { id: 'general',   label: 'General' },
  { id: 'team',      label: 'Team' },
  { id: 'ai',        label: 'AI Model' },
  { id: 'api-keys',  label: 'API Keys' },
  { id: 'danger',    label: 'Danger Zone' },
] as const

type TabId = (typeof TABS)[number]['id']

// Source support used to be its own tab. It is about how answers are checked
// against the knowledge base, so it now sits under AI Model. Old links to
// ?tab=source-support land there rather than on General.
const RENAMED_TABS: Record<string, TabId> = { 'source-support': 'ai' }

// The website chat moved to its own page, AI Chat (/ai-chat), with a link of
// its own in the sidebar. Old links to ?tab=widget land there.
const MOVED_TAB_PAGES: Record<string, string> = { widget: '/ai-chat' }

// Integrations moved to their own page (/integrations) — old bookmarks and
// links using ?tab=<integration> still work, redirected rather than left to
// 404 or silently land on General with no explanation.
const INTEGRATION_TAB_IDS = new Set([
  'discord', 'slack', 'google-chat', 'telegram', 'discourse', 'circle', 'email', 'github', 'notion',
])

function resolveTab(param: string | null): TabId {
  if (param && param in RENAMED_TABS) return RENAMED_TABS[param]
  return TABS.some((t) => t.id === param) ? (param as TabId) : 'general'
}

export default function SettingsPage() {
  const searchParams = useSearchParams()
  const router = useRouter()
  const [slaConfigs, setSlaConfigs] = useState<SLAConfig[] | null>(null)

  const tabParam = searchParams.get('tab')
  const activeTab = resolveTab(tabParam)

  const setTab = (id: TabId) => {
    const params = new URLSearchParams(searchParams.toString())
    params.set('tab', id)
    router.replace(`/settings?${params.toString()}`, { scroll: false })
  }

  useEffect(() => {
    fetch('/api/sla')
      .then((r) => (r.ok ? r.json() : null))
      .then((rows) => { if (Array.isArray(rows)) setSlaConfigs(rows) })
      .catch(() => {})
  }, [])

  useEffect(() => {
    if (tabParam && tabParam in MOVED_TAB_PAGES) {
      router.replace(MOVED_TAB_PAGES[tabParam])
    } else if (tabParam && INTEGRATION_TAB_IDS.has(tabParam)) {
      router.replace(`/integrations?tab=${tabParam}`)
    }
  }, [tabParam, router])

  if (tabParam && (tabParam in MOVED_TAB_PAGES || INTEGRATION_TAB_IDS.has(tabParam))) return null

  return (
    <Page>
      <PageHeader
        title="Settings"
        description={
          <>
            Manage AI behavior, team access, and workspace configuration. Connect channels and services under{' '}
            <Link href="/integrations" className="text-blue-600 hover:underline">Integrations</Link>.
          </>
        }
      />

      {/* Tab bar */}
      <div className="dashboard-tabs flex min-w-0 gap-1 overflow-x-auto rounded-xl border border-slate-200 bg-white p-2" role="tablist">
        {TABS.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={activeTab === tab.id}
            onClick={() => setTab(tab.id)}
            className={[
              'shrink-0 rounded-xl px-3 py-2 text-sm font-medium whitespace-nowrap transition-colors',
              activeTab === tab.id
                ? 'bg-[#082e50] text-white shadow-none'
                : 'text-slate-500 hover:bg-slate-100 hover:text-slate-900',
            ].join(' ')}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Tab panels */}
      {activeTab === 'general' && <GeneralSection slaConfigs={slaConfigs} />}

      {activeTab === 'team' && (
        <section>
          <TeamSection />
        </section>
      )}

      {activeTab === 'ai' && (
        <div className="space-y-8">
          <AIModelSection />
          <KbPageTitlesSection />
          <SourceSupportSection />
        </div>
      )}

      {activeTab === 'api-keys' && (
        <section>
          <ApiKeysSection />
        </section>
      )}

      {activeTab === 'danger' && (
        <section>
          <DangerZoneSection />
        </section>
      )}
    </Page>
  )
}
