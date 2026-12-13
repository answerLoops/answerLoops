// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import { render, screen } from '@testing-library/react'

// The marketing chrome (nav, footer, trial CTA) is not what is under test, and
// it pulls in session and site config. A pass-through keeps the page body.
vi.mock('@/components/marketing/layout', () => ({
  MarketingPage: ({ children }: { children: ReactNode }) => <main>{children}</main>,
  PageHero: ({ title, children }: { title: string; children: ReactNode }) => (
    <header>
      <h1>{title}</h1>
      {children}
    </header>
  ),
  TrialCta: () => null,
}))

const { IntentPage } = await import('@/components/marketing/intent-page')

const baseProps = {
  navState: { signedIn: false } as never,
  eyebrow: 'Use case',
  title: 'Answer questions',
  intro: 'Intro.',
  audience: 'Teams.',
  highlights: [{ title: 'First highlight', body: 'Body.' }],
  workflow: [{ step: '01', title: 'Connect', body: 'Connect it.' }],
  comparison: [{ question: 'Is it on by default?', answer: 'No.' }],
  docs: [{ label: 'Setup', href: '/docs/setup' }],
  schema: { name: 'Answer questions', description: 'Description.', path: '/answer-questions' },
}

function headings() {
  return screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)
}

describe('IntentPage', () => {
  it('shows a heading over the highlights only when one is given', () => {
    const { unmount } = render(<IntentPage {...baseProps} />)
    expect(headings()).not.toContain('Why it helps')
    unmount()

    render(<IntentPage {...baseProps} highlightsHeading="Why it helps" />)
    expect(headings()).toContain('Why it helps')
  })

  it('places page-specific sections after the highlights and before setup', () => {
    render(
      <IntentPage {...baseProps} highlightsHeading="Why it helps">
        <section>
          <h2>What happens to a question</h2>
        </section>
      </IntentPage>
    )
    const order = headings()
    const extra = order.indexOf('What happens to a question')
    expect(extra).toBeGreaterThan(order.indexOf('Why it helps'))
    expect(extra).toBeLessThan(order.indexOf('Set up your workflow'))
  })

  it('renders nothing extra when a page passes no sections', () => {
    render(<IntentPage {...baseProps} />)
    expect(headings()).toEqual(['Set up your workflow', 'Setup questions'])
  })
})
