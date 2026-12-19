import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { type ReactNode } from 'react'
import { ComparisonPage } from '@/components/marketing/comparison-page'
import { COMPARISONS } from '@/lib/marketing/comparisons'
import { TRIAL_CTA_NOTE } from '@/lib/marketing/plan-summary'
import { readFileSync } from 'node:fs'

vi.mock('@/components/marketing/layout', () => ({
  MarketingPage: ({ children }: { children: ReactNode }) => <main>{children}</main>,
  PageHero: ({ title, children, aside }: { title: string; children: ReactNode; aside?: ReactNode }) => <section><h1>{title}</h1>{children}{aside}</section>,
  TrialCta: () => <section>Trial CTA</section>,
}))

describe('comparison conversion and discovery', () => {
  const html = renderToStaticMarkup(<ComparisonPage
    competitor="Pylon" heroTitle="Pylon Alternative for Community Support" slug="pylon"
    intro="Compare support workflows." competitorSummary="B2B support." source="https://www.usepylon.com/pricing"
    rows={[{ feature: 'Pricing', us: 'Workspace pricing', them: 'Seat pricing' }]}
    bestFor={{ us: 'Community teams', them: 'B2B accounts' }}
    faq={[{ question: 'Can I self-host?', answer: 'Yes.' }]}
    featuredAlternatives={['plain', 'zendesk-ai']}
  />)
  it('shows the decision and trial disclosure before the detail table', () => {
    expect(html).toContain('Pylon Alternative for Community Support')
    expect(html.indexOf('Start your free trial')).toBeLessThan(html.indexOf('side by side</h2>'))
    expect(html).toContain(TRIAL_CTA_NOTE)
    expect(html).toContain('Community teams')
    expect(html).toContain('B2B accounts')
  })
  it('links to interactive product proof and all other comparison pages', () => {
    for (const href of ['/#time-savings', '/support-example', '/support-workflow', '/alternatives']) expect(html).toContain(`href="${href}"`)
    for (const { slug } of COMPARISONS.filter(c => c.slug !== 'pylon')) expect(html).toContain(`href="/vs/${slug}"`)
    expect(html).toContain('Can I self-host?')
    expect(html).toContain('FAQPage')
  })
  it('indexes every comparison in both discovery files', () => {
    const sitemap = readFileSync('app/sitemap.ts', 'utf8')
    const llms = readFileSync('public/llms.txt', 'utf8')
    for (const { slug } of COMPARISONS) {
      expect(sitemap).toContain(`path: '/vs/${slug}'`)
      expect(llms).toContain(`https://answerloops.com/vs/${slug}`)
    }
  })
})
