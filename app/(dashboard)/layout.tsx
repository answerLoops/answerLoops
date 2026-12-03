import './dashboard-theme.css'
import Link from 'next/link'
import { LogoMark } from '@/components/logo'
import { getUnreadCount } from '@/lib/db/queries/notifications'
import { getOrg } from '@/lib/db/queries/orgs'
import { NotificationBell } from '@/components/notifications/notification-bell'
import { DashboardLive } from '@/components/dashboard/dashboard-live'
import { IdleSignOut } from '@/components/auth/idle-sign-out'
import { sessionIdleHours } from '@/lib/auth/session-lifetime'
import { SidebarNav } from '@/components/dashboard/sidebar-nav'
import { SectionNav } from '@/components/dashboard/section-nav'
import { MobileDrawer } from '@/components/ui/mobile-drawer'
import { FeedbackWidget } from '@/components/feedback/feedback-widget'
import { isFeedbackWidgetEnabled } from '@/lib/product-feedback/enabled'
import { AIUsageBanner } from '@/components/dashboard/ai-usage-banner'
import { DeflectionStatusBanner } from '@/components/dashboard/deflection-status-banner'
import { TrialEndingBanner } from '@/components/dashboard/trial-ending-banner'
import { getSubscription } from '@/lib/db/queries/billing'
import { trialDaysLeft, TRIAL_WARNING_DAYS } from '@/lib/billing/trial'
import { logout } from '@/lib/actions/auth'
import { auth } from '@/auth'
import { DEFAULT_ORG_ID } from '@/lib/db/schema'
import { getBudgetStatus } from '@/lib/billing/platform-ai-budget'
import { listIntegrations } from '@/lib/db/queries/integrations'
import { getRepos } from '@/lib/db/queries/github'
import { MARKETING_URL } from '@/lib/site'
import { resolveChangelogUrl } from '@/lib/marketing/changelog-link'

const PLATFORM_LABEL: Record<string, string> = {
  discord: 'Discord',
  slack: 'Slack',
  google_chat: 'Google Chat',
  telegram: 'Telegram',
  email: 'Email',
}

export const dynamic = 'force-dynamic'

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  const session = await auth()
  const orgId = session?.orgId ?? DEFAULT_ORG_ID
  const unreadCount = await getUnreadCount(orgId)
  // The workspace name chosen at onboarding (and changeable in Settings,
  // General) is the organization's name, shown top left.
  const workspaceName = (await getOrg(orgId))?.name ?? 'Your workspace'

  // Hosted workspaces without their own key run on included AI usage; the
  // banner warns at 80% and when it's used up. Null for self-hosted, for a
  // workspace with its own key, or with no live subscription.
  const usageStatus = await getBudgetStatus(orgId)

  // The card-free trial's last days. Only a trial this app runs qualifies; a
  // paid plan, or a legacy trial with a card on file, has nothing to warn about.
  const subscription = await getSubscription(orgId)
  const trialDays = subscription ? trialDaysLeft(subscription) : null
  const trialEnding = trialDays !== null && trialDays > 0 && trialDays <= TRIAL_WARNING_DAYS ? trialDays : null

  // Same "actually connected" check the Integrations page's tab-bar dots use —
  // a row can exist without the integration being genuinely connected (e.g.
  // a Google Chat pairing started but never completed), so existence alone
  // isn't enough; enabled === 1 (plus team_id for Google Chat) is.
  const [integrations, repos] = await Promise.all([listIntegrations(orgId), getRepos(orgId)])
  const offPlatforms = integrations
    .filter((i) => i.enabled === 1 && (i.platform !== 'google_chat' || !!i.team_id) && i.auto_deflect_enabled === 0)
    .map((i) => PLATFORM_LABEL[i.platform] ?? i.platform)
  if (repos.some((r) => r.auto_deflect_enabled === 0)) offPlatforms.push('GitHub')

  // The changelog is a marketing page, so a self-hosted install has none to
  // link to and the sidebar drops the entry. Resolved here rather than in the
  // sidebar because this is a server component and can read the deployment
  // flag; the sidebar is a client component and cannot.
  const changelogUrl = resolveChangelogUrl() ?? undefined

  const sidebarContent = (
    <>
      <div className="border-b border-slate-200 px-4 py-5">
        <Link href="/dashboard" className="flex items-center gap-3 rounded-xl px-2 py-1.5 transition hover:bg-slate-50">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-blue-300/15 bg-blue-400/10 shadow-[inset_0_1px_rgba(255,255,255,0.06)]">
            <LogoMark size={25} />
          </div>
          <div>
            <div className="text-sm font-semibold tracking-[-0.02em] text-slate-950">answer<span className="text-[#0e7c8f]">Loops</span></div>
            <div className="mt-0.5 text-[0.5625rem] font-medium uppercase tracking-[0.14em] text-slate-400">Agent operations</div>
          </div>
        </Link>
      </div>
      <SidebarNav changelogUrl={changelogUrl} />
    </>
  )

  return (
    <div className="dashboard-shell dashboard-theme brand-system flex h-dvh bg-white">
      <DashboardLive />
      <IdleSignOut idleHours={sessionIdleHours()} />
      {isFeedbackWidgetEnabled() && <FeedbackWidget />}
      {/* Sidebar — desktop only */}
      <aside className="dashboard-sidebar hidden w-64 shrink-0 flex-col border-r border-slate-200 bg-white md:flex">
        {sidebarContent}
      </aside>

      {/* Main */}
      <div className="flex-1 flex flex-col overflow-hidden min-w-0">
        {/* Topnav */}
        <header className="dashboard-topbar flex h-16 shrink-0 items-center border-b border-slate-200 bg-white px-3 md:px-7">
          <MobileDrawer triggerLabel="Open navigation" triggerClassName="md:hidden">
            <div className="dashboard-theme dashboard-sidebar flex h-full flex-col bg-white">{sidebarContent}</div>
          </MobileDrawer>
          <div className="ml-3 hidden min-w-0 items-center gap-3 md:flex">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-blue-100 bg-blue-50 text-blue-600">
              <span className="h-1.5 w-1.5 rounded-full bg-[#168fa3]" />
            </div>
            <div className="min-w-0">
              <p className="text-[0.625rem] font-semibold uppercase tracking-[0.15em] text-slate-400">Workspace</p>
              <p className="max-w-xs truncate text-xs font-semibold text-slate-700" title={workspaceName} data-testid="workspace-name">
                {workspaceName}
              </p>
            </div>
          </div>
          {/* ml-auto (not justify-between) — the drawer trigger is display:none
              at md+, which removes it from flex layout entirely; with only one
              flex child left, justify-between degenerates to flex-start and
              this cluster would collapse to the header's left edge. */}
          <div className="flex items-center gap-3 ml-auto">
            <Link href={MARKETING_URL} className="flex items-center gap-1.5 rounded-full border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-500 transition hover:border-blue-200 hover:text-blue-700">
              <svg className="h-3 w-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                <path d="m15 18-6-6 6-6"/>
              </svg>
              Website
            </Link>
            <div className="h-5 w-px bg-slate-200" />
            <NotificationBell unreadCount={unreadCount} />
            <form action={logout}>
              <button
                type="submit"
                className="rounded-full px-3 py-1.5 text-xs font-medium text-slate-500 transition hover:bg-slate-100 hover:text-slate-900"
              >
                Sign out
              </button>
            </form>
          </div>
        </header>
        <main className="dashboard-content relative flex-1 overflow-y-auto">
          <div className="dashboard-grid pointer-events-none absolute inset-0" />
          <div className="relative mx-auto w-full max-w-[1500px] p-4 sm:p-6 md:p-8 lg:p-10">
            {trialEnding !== null && <TrialEndingBanner daysLeft={trialEnding} />}
            {usageStatus && <AIUsageBanner status={usageStatus} />}
            <DeflectionStatusBanner offPlatforms={offPlatforms} />
            <SectionNav />
            {children}
            {/* Room for the floating Feedback pill, so it never covers the
                last button or row on a page. */}
            {isFeedbackWidgetEnabled() && <div aria-hidden className="h-16" />}
          </div>
        </main>
      </div>
    </div>
  )
}
