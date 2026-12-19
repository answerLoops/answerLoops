'use client'

import Image from 'next/image'
import Link from 'next/link'
import { useId, useRef, useState, type KeyboardEvent } from 'react'
import { ArrowUpRight, BookOpen, ChartNoAxesCombined, ClipboardCheck, Inbox, LayoutDashboard, Maximize2 } from 'lucide-react'
import { getShot } from '@/components/docs/shots'

// Use the same current product screenshots as the documentation.
const FEATURES = [
  {
    shot: 'ticket-detail',
    caption: 'Example workspace · auto-reply enabled for this example',
    icon: ClipboardCheck,
    tab: 'Review drafts',
    title: 'Start with a draft, not a blank page',
    body: 'Start with a complete answer from your docs and see the AI assessment alongside it. By default, your team approves, edits, or dismisses each draft before anything posts.',
    href: '/docs/product/tickets',
    linkLabel: 'How ticket review works',
  },
  {
    shot: 'tickets-list',
    icon: Inbox,
    tab: 'Track every question',
    title: 'Every question becomes a ticket',
    body: 'See which platform each question came from, whether it’s Discord, Slack, Circle, email, or another connected channel. Track every question from first contact to resolution, with the full conversation, status, and deadlines in one inbox.',
    href: '/docs/product/tickets',
    linkLabel: 'How ticket tracking works',
  },
  {
    shot: 'dashboard',
    icon: LayoutDashboard,
    tab: 'Prioritize questions',
    title: 'Know which questions need your attention',
    body: 'See what has been answered, what still needs your team, and which questions have missed your response targets.',
    href: '/docs/product/dashboard',
    linkLabel: 'Tour the dashboard',
  },
  {
    shot: 'knowledge-gaps',
    icon: BookOpen,
    tab: 'Improve your guides',
    title: 'Find the gaps in your existing knowledge',
    body: 'See the questions the AI couldn’t answer and start a missing article from the question. Available on Pro and Enterprise.',
    href: '/docs/product/knowledge-gaps',
    linkLabel: 'How knowledge gaps work',
  },
  {
    shot: 'analytics',
    icon: ChartNoAxesCombined,
    tab: 'Track progress',
    title: 'See how your support is improving',
    body: 'Track automatically resolved questions and estimated time savings. On Pro and Enterprise, see how customers rate the answers.',
    href: '/docs/product/analytics',
    linkLabel: 'Read about analytics',
  },
] as const

export function FeatureShowcase() {
  const [active, setActive] = useState(0)
  const id = useId()
  const tabs = useRef<Array<HTMLButtonElement | null>>([])

  function handleTabKey(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let next: number
    switch (event.key) {
      case 'ArrowRight': next = (index + 1) % FEATURES.length; break
      case 'ArrowLeft': next = (index - 1 + FEATURES.length) % FEATURES.length; break
      case 'Home': next = 0; break
      case 'End': next = FEATURES.length - 1; break
      default: return
    }
    event.preventDefault()
    setActive(next)
    tabs.current[next]?.focus()
  }

  return (
    <div className="product-tour">
      <div className="product-tour-tabs" role="tablist" aria-label="Explore the workspace">
        {FEATURES.map(({ shot, icon: Icon, tab }, index) => (
          <button
            key={shot}
            ref={(element) => { tabs.current[index] = element }}
            type="button"
            role="tab"
            id={`${id}-tab-${shot}`}
            aria-selected={active === index}
            aria-controls={`${id}-panel-${shot}`}
            tabIndex={active === index ? 0 : -1}
            onClick={() => setActive(index)}
            onKeyDown={(event) => handleTabKey(event, index)}
          >
            <Icon size={22} strokeWidth={1.8} aria-hidden="true" />
            <span>{tab}</span>
          </button>
        ))}
      </div>
      {FEATURES.map((feature, index) => {
        const shot = getShot(feature.shot)
        return (
          <section
            key={feature.shot}
            role="tabpanel"
            id={`${id}-panel-${feature.shot}`}
            aria-labelledby={`${id}-tab-${feature.shot}`}
            tabIndex={0}
            hidden={active !== index}
            className="product-tour-panel"
          >
            <div className="product-tour-copy">
              <div>
                <h3>{feature.title}</h3>
                <p>{feature.body}</p>
              </div>
              <Link href={feature.href} className="marketing-text-link">
                {feature.linkLabel} <ArrowUpRight size={15} aria-hidden="true" />
              </Link>
            </div>
            <figure className="product-tour-figure">
              <a href={shot.src} target="_blank" rel="noopener noreferrer" aria-label={`View full-size screenshot: ${feature.tab} (opens in a new tab)`}>
                <Image
                  src={shot.src}
                  width={shot.width}
                  height={shot.height}
                  alt={shot.alt}
                  sizes="(min-width: 1280px) 1140px, calc(100vw - 40px)"
                />
                <span className="product-tour-image-caption">
                  <span>{'caption' in feature ? feature.caption : 'Example workspace'}</span>
                  <span className="product-tour-zoom"><Maximize2 size={14} aria-hidden="true" /> View full size</span>
                </span>
              </a>
            </figure>
          </section>
        )
      })}
    </div>
  )
}
