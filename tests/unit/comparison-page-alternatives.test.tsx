// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import { render, screen, within } from '@testing-library/react'
import { COMPARISONS, alternativesTo } from '@/lib/marketing/comparisons'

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

const { ComparisonPage } = await import('@/components/marketing/comparison-page')

const baseProps = {
  competitor: 'Pylon',
  slug: 'pylon',
  source: 'https://example.com/',
  competitorSummary: 'Summary.',
  intro: 'Intro.',
  rows: [{ feature: 'Channels', us: 'Ours.', them: 'Theirs.' }],
  bestFor: { us: 'Choose us when.', them: 'Choose them when.' },
}

function faqSchema(container: HTMLElement) {
  const script = container.querySelector('script[type="application/ld+json"]')
  if (!script?.textContent) throw new Error('no JSON-LD on the page')
  const graph = JSON.parse(script.textContent)['@graph'] as Array<Record<string, unknown>>
  const faq = graph.find((node) => node['@type'] === 'FAQPage')
  return (faq?.mainEntity ?? []) as Array<{ name: string; acceptedAnswer: { text: string } }>
}

describe('alternativesTo', () => {
  it('lists every other comparison and never the page itself', () => {
    const list = alternativesTo('pylon')
    expect(list).toHaveLength(COMPARISONS.length - 1)
    expect(list.map((c) => c.slug)).not.toContain('pylon')
  })

  it('puts the featured comparisons first, in the order given', () => {
    const list = alternativesTo('pylon', ['zendesk-ai', 'plain'])
    expect(list.slice(0, 2).map((c) => c.slug)).toEqual(['zendesk-ai', 'plain'])
    // Featured entries are moved, not duplicated.
    expect(new Set(list.map((c) => c.slug)).size).toBe(list.length)
  })

  it('ignores featured slugs that are unknown or the page itself', () => {
    const list = alternativesTo('pylon', ['no-such-page', 'pylon', 'plain'])
    expect(list[0].slug).toBe('plain')
    expect(list).toHaveLength(COMPARISONS.length - 1)
  })
})

describe('ComparisonPage', () => {
  it('links to every other comparison under "<competitor> alternatives"', () => {
    render(<ComparisonPage {...baseProps} featuredAlternatives={['plain']} />)
    const section = screen.getByRole('region', { name: 'Pylon alternatives' })
    const links = within(section).getAllByRole('link')
    const hrefs = links.map((a) => a.getAttribute('href'))
    expect(hrefs[0]).toBe('/vs/plain')
    expect(hrefs).not.toContain('/vs/pylon')
    expect(hrefs).toContain('/alternatives')
    expect(hrefs.filter((h) => h?.startsWith('/vs/'))).toHaveLength(COMPARISONS.length - 1)
  })

  it('shows no FAQ section when the page has no questions', () => {
    const { container } = render(<ComparisonPage {...baseProps} />)
    expect(screen.queryByRole('region', { name: /common questions/ })).toBeNull()
    // The schema still carries the two "when to choose" answers shown as cards.
    expect(faqSchema(container)).toHaveLength(2)
  })

  it('renders each FAQ visibly and publishes the same questions as FAQPage schema', () => {
    const faq = [
      { question: 'Is it priced per seat?', answer: 'No, per workspace.' },
      { question: 'Can I self-host it?', answer: 'Yes, under AGPL-3.0.' },
    ]
    const { container } = render(<ComparisonPage {...baseProps} faq={faq} />)
    const section = screen.getByRole('region', { name: 'answerLoops and Pylon: common questions' })
    for (const item of faq) {
      expect(within(section).getByRole('heading', { name: item.question })).toBeTruthy()
      expect(within(section).getByText(item.answer)).toBeTruthy()
    }
    const published = faqSchema(container)
    expect(published).toHaveLength(4)
    expect(published.slice(2).map((q) => [q.name, q.acceptedAnswer.text])).toEqual(
      faq.map((q) => [q.question, q.answer]),
    )
  })
})
