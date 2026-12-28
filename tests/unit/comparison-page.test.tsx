import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { type ReactNode } from 'react'
import { ComparisonPage } from '@/components/marketing/comparison-page'
import { COMPARISONS } from '@/lib/marketing/comparisons'
import { getComparisonBuyerContent } from '@/lib/marketing/comparison-buyer-content'
import { STARTING_ANNUAL_MONTHLY_PRICE, STARTING_MONTHLY_PRICE } from '@/lib/marketing/plan-summary'
import { TRIAL_DAYS } from '@/lib/billing/plans'
import { getShot } from '@/components/docs/shots'
import { existsSync, readFileSync } from 'node:fs'

vi.mock('@/components/marketing/layout', () => ({
  MarketingPage: ({ children }: { children: ReactNode }) => <main>{children}</main>,
  PageHero: ({ title, children, aside }: { title: string; children: ReactNode; aside?: ReactNode }) => <section><h1>{title}</h1>{children}{aside}</section>,
  TrialCta: () => <section>Trial CTA</section>,
}))

describe('comparison conversion and discovery', () => {
  const buyer = getComparisonBuyerContent('pylon')!
  const html = renderToStaticMarkup(<ComparisonPage
    competitor="Pylon" heroTitle="Pylon Alternative for Community Support" slug="pylon"
    intro="Compare support workflows." competitorSummary="B2B support." source="https://www.usepylon.com/pricing"
    rows={[{ feature: 'Pricing', us: 'Workspace pricing', them: 'Seat pricing' }]}
    bestFor={{ us: 'Community teams', them: 'B2B accounts' }}
    featuredAlternatives={['plain', 'zendesk-ai']}
  />)
  const detailTableIndex = html.indexOf('side by side</h2>')

  it('shows a buyer-specific answer, reasons, product evidence, and trial disclosure before the detail table', () => {
    expect(detailTableIndex).toBeGreaterThan(0)
    for (const heading of [
      'Start your free trial',
      'Why choose answerLoops over Pylon?',
      'See what your team gets, not just what AI promises.',
      'Evaluate the product before you commit.',
    ]) {
      expect(html.indexOf(heading)).toBeGreaterThanOrEqual(0)
      expect(html.indexOf(heading)).toBeLessThan(detailTableIndex)
    }
    expect(html).toContain('Free for ' + TRIAL_DAYS + ' days. No credit card required.')
    expect(html).toContain(STARTING_ANNUAL_MONTHLY_PRICE + '/month billed annually')
    expect(html).toContain(STARTING_MONTHLY_PRICE + ' month to month')
    expect(html).toContain('Community teams')
    expect(html).toContain('B2B accounts')
    for (const reason of buyer.reasons) {
      // The evidence links are rendered before the table rather than hidden in SEO data.
      expect(html.slice(0, detailTableIndex)).toContain(`href="${reason.proof.href}"`)
    }
  })

  it('links to interactive product proof, product maturity resources, and all other comparison pages', () => {
    for (const href of ['/#time-savings', '/support-example', '/support-workflow', '/docs/quickstart-cloud', '/docs/product/team', '/changelog', '/architecture', '/privacy', '/self-hosting-proof', '/alternatives']) expect(html).toContain(`href="${href}"`)
    for (const { slug } of COMPARISONS.filter(c => c.slug !== 'pylon')) expect(html).toContain(`href="/vs/${slug}"`)
    const shot = getShot('tickets-list')
    expect(existsSync(`public${shot.src}`)).toBe(true)
    expect(html).toContain(`href="${shot.src}"`)
    expect(html).toContain('Product screenshot · Example workspace')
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
