'use client'

import type { ReactNode } from 'react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { planIncludesFeature, type Feature } from '@/lib/billing/entitlements'
import { LockBadge } from '@/components/billing/locked-feature'
import { usePlanId } from '@/components/billing/use-plan-id'

interface NavItem {
  group: string
  href: string
  label: string
  feature?: Feature
  /** Other pages that belong under this entry, so it stays highlighted on them. */
  alsoActiveOn?: string[]
  icon: ReactNode
  /**
   * Pages shown indented under this entry, always visible, so a page that
   * belongs to a section can still be reached in one click from anywhere.
   */
  children?: { href: string; label: string }[]
}

function isOn(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`)
}

const navItems: NavItem[] = [
  {
    group: 'Monitor',
    href: '/dashboard',
    label: 'Dashboard',
    icon: (
      <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/>
      </svg>
    ),
  },
  {
    group: 'Monitor',
    href: '/analytics',
    label: 'Analytics',
    icon: (
      <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M3 3v18h18"/><path d="m19 9-5 5-4-4-3 3"/>
      </svg>
    ),
  },
  {
    group: 'Support',
    href: '/tickets',
    label: 'Tickets',
    alsoActiveOn: ['/leads'],
    icon: (
      <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>
      </svg>
    ),
  },
  {
    group: 'Improve',
    href: '/kb',
    label: 'Knowledge Base',
    alsoActiveOn: ['/faq', '/simulation'],
    icon: (
      <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/>
      </svg>
    ),
  },
  {
    group: 'Configure',
    href: '/billing',
    label: 'Billing',
    icon: (
      <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <rect x="1" y="4" width="22" height="16" rx="2" ry="2"/><line x1="1" y1="10" x2="23" y2="10"/>
      </svg>
    ),
  },
  {
    group: 'Configure',
    href: '/integrations',
    label: 'Integrations',
    // The chat visitors use on the business's own website. It has its own page
    // and its own link here so owners find it without opening Integrations.
    children: [{ href: '/ai-chat', label: 'AI Chat' }],
    icon: (
      <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <rect x="2" y="9" width="6" height="6" rx="1"/><rect x="16" y="9" width="6" height="6" rx="1"/><path d="M8 12h8"/>
      </svg>
    ),
  },
  {
    group: 'Configure',
    href: '/settings',
    label: 'Settings',
    icon: (
      <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>
      </svg>
    ),
  },
]

export function SidebarNav({ changelogUrl }: { changelogUrl?: string }) {
  const pathname = usePathname()
  const groups = ['Monitor', 'Support', 'Improve', 'Configure'] as const
  const planId = usePlanId()

  return (
    <nav className="dashboard-navigation flex flex-1 flex-col overflow-y-auto px-3 py-5">
      <div className="flex-1 space-y-5">
        {groups.map((group) => (
          <div key={group}>
            <p className="mb-1.5 px-3 text-[0.625rem] font-semibold uppercase tracking-[0.17em] text-slate-400">
              {group}
            </p>
            <div className="space-y-0.5">
              {navItems.filter((item) => item.group === group).map((item) => {
                const active = [item.href, ...(item.alsoActiveOn ?? [])].some((href) => isOn(pathname, href))
                const locked = !!item.feature && planId !== null && !planIncludesFeature(planId, item.feature)
                return (
                  <div key={item.href}>
                  <Link
                    href={item.href}
                    aria-current={active ? 'page' : undefined}
                    className={`group flex items-center gap-3 rounded-xl px-3 py-2.5 text-[0.8125rem] font-medium transition-all duration-150 ${
                      active
                        ? 'bg-[#e3f1f2] text-[#082e50] ring-1 ring-[#c4dfe2]'
                        : 'text-slate-600 hover:bg-slate-50 hover:text-slate-950'
                    }`}
                  >
                    <span className={active ? 'text-[#168fa3]' : 'text-slate-400 group-hover:text-blue-500'}>{item.icon}</span>
                    {item.label}
                    {locked && <span className="ml-auto"><LockBadge /></span>}
                    {!locked && active && <span className="ml-auto h-1.5 w-1.5 rounded-full bg-[#168fa3]" />}
                  </Link>
                  {item.children?.map((child) => {
                    const childActive = isOn(pathname, child.href)
                    return (
                      <Link
                        key={child.href}
                        href={child.href}
                        aria-current={childActive ? 'page' : undefined}
                        className={`group mt-0.5 ml-[1.375rem] flex items-center gap-2.5 rounded-xl border-l border-slate-200 py-2 pl-4 pr-3 text-[0.8125rem] font-medium transition-all duration-150 ${
                          childActive
                            ? 'bg-[#e3f1f2] text-[#082e50] ring-1 ring-[#c4dfe2]'
                            : 'text-slate-600 hover:bg-slate-50 hover:text-slate-950'
                        }`}
                      >
                        {child.label}
                        {childActive && <span className="ml-auto h-1.5 w-1.5 rounded-full bg-[#168fa3]" />}
                      </Link>
                    )
                  })}
                  </div>
                )
              })}
            </div>
          </div>
        ))}
      </div>
      <div className="mt-4 border-t border-slate-200 pt-3">
        <a
          href="/docs"
          target="_blank"
          rel="noopener noreferrer"
          className="flex items-center gap-3 rounded-xl px-3 py-2.5 text-[0.8125rem] font-medium text-slate-600 transition hover:bg-slate-50 hover:text-slate-950"
        >
          <span className="text-slate-400">
            <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/><polyline points="10 9 9 9 8 9"/>
            </svg>
          </span>
          Docs
          <svg className="ml-auto h-3 w-3 text-slate-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/>
          </svg>
        </a>
        {/* Passed down from the dashboard layout, which is a server component
            and can read the deployment flag directly. Absent on a self-hosted
            install, which 404s /changelog. */}
        {changelogUrl && (
          <a
            href={changelogUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center gap-3 rounded-xl px-3 py-2.5 text-[0.8125rem] font-medium text-slate-600 transition hover:bg-slate-50 hover:text-slate-950"
          >
            <span className="text-slate-400">
              <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 2v4"/><path d="m16.2 7.8 2.9-2.9"/><path d="M18 12h4"/><path d="m16.2 16.2 2.9 2.9"/><path d="M12 18v4"/><path d="m4.9 19.1 2.9-2.9"/><path d="M2 12h4"/><path d="m4.9 4.9 2.9 2.9"/>
              </svg>
            </span>
            What&rsquo;s new
            <svg className="ml-auto h-3 w-3 text-slate-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/>
            </svg>
          </a>
        )}
      </div>
    </nav>
  )
}
