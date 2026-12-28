// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/react'

vi.mock('next/navigation', () => ({
  redirect: vi.fn(),
  notFound: vi.fn(),
  usePathname: () => '/pricing',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('@/lib/marketing/nav-state', () => ({ resolveNavState: async () => 'anonymous' }))

import PricingPage, { metadata } from '@/app/pricing/page'
import { ORDERED_PLANS, TRIAL_DAYS, annualMonthlyPrice } from '@/lib/billing/plans'
import { PRICING_FAQ, formatPrice, isCustomPriced } from '@/lib/marketing/pricing'
import { PRODUCT_DESCRIPTION, SOFTWARE_ID } from '@/lib/site-identity'

type Node = Record<string, unknown> & { '@type': string; '@id'?: string }

function graphNodes(container: HTMLElement): Node[] {
  return [...container.querySelectorAll('script[type="application/ld+json"]')].flatMap((script) => {
    const data = JSON.parse(script.textContent ?? '{}') as { '@graph'?: Node[] } & Node
    return data['@graph'] ?? [data]
  })
}

function nodeOfType(nodes: Node[], type: string): Node {
  const matches = nodes.filter((node) => node['@type'] === type)
  expect(matches, type).toHaveLength(1)
  return matches[0]
}

async function renderPricing() {
  return render(await PricingPage({ searchParams: Promise.resolve({}) }))
}

const pricedPlans = ORDERED_PLANS.filter((plan) => !isCustomPriced(plan.id))

beforeEach(() => {
  vi.stubEnv('DEPLOYMENT_MODE', 'cloud')
  // The page's chat launcher asks the app for its config; nothing here needs it.
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 404 })))
})

afterEach(() => {
  cleanup()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('pricing page subject', () => {
  it('names answerLoops pricing in the title, the description, the schema and on the page', async () => {
    const { container } = await renderPricing()
    const page = nodeOfType(graphNodes(container), 'WebPage')

    expect(String(metadata.title)).toMatch(/^answerLoops pricing/)
    expect(metadata.description).toMatch(/^answerLoops pricing/)
    expect(page.name).toBe('answerLoops pricing')
    expect(container.querySelector('.marketing-eyebrow')?.textContent).toBe('answerLoops pricing')
  })

  it('leads with the trial length and the lowest price, and names both billing terms under it', async () => {
    const { container } = await renderPricing()
    const headings = container.querySelectorAll('h1')
    expect(headings).toHaveLength(1)
    const standard = ORDERED_PLANS.find((plan) => plan.id === 'standard')!
    const annualPrice = formatPrice(annualMonthlyPrice(standard))
    const terms = `${annualPrice}/month billed annually or ${formatPrice(standard.priceMonthly)} month to month.`
    expect(headings[0].textContent).toBe(`Free for ${TRIAL_DAYS} days. Plans starting at ${annualPrice}/month.`)
    expect(container.querySelector('.marketing-hero')!.textContent).toContain(`No credit card required. ${terms}`)
    expect(metadata.description).toContain(`free for ${TRIAL_DAYS} days with no card. Standard is ${terms}`)
    expect(metadata.alternates?.canonical).toBe('/pricing')
  })

  it('puts the no-card promise and a start-trial button in the hero, before the plan cards', async () => {
    const { container } = await renderPricing()
    const hero = container.querySelector('.marketing-hero')!
    expect(hero.textContent).toMatch(/No credit card required/)
    const start = [...hero.querySelectorAll('a')].find((a) => /Start your free trial/.test(a.textContent ?? ''))
    expect(start?.getAttribute('href')).toBeTruthy()
    const plans = container.querySelector('#plans')!
    expect(hero.compareDocumentPosition(plans) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    // The AI-usage detail sits after the comparison, not between the hero and the cards.
    const costNote = container.querySelector('.pricing-cost-note')!
    expect(plans.contains(costNote)).toBe(false)
    expect(container.querySelector('#comparison')!.contains(costNote)).toBe(true)
  })
})

describe('pricing page answers', () => {
  it('opens its FAQ with what each plan costs, taken from the plan data', () => {
    const [first] = PRICING_FAQ
    expect(first.q).toBe('How much does answerLoops cost?')
    for (const plan of pricedPlans) {
      expect(first.a).toContain(`${plan.name} is ${formatPrice(plan.priceMonthly)} a month`)
    }
    // The annual prices are the per-month equivalents, and say so.
    const annual = first.a.match(/, or (.+?) a month billed annually\./)?.[1] ?? ''
    for (const plan of pricedPlans) expect(annual).toContain(formatPrice(annualMonthlyPrice(plan)))
    for (const plan of ORDERED_PLANS.filter((p) => isCustomPriced(p.id))) {
      expect(first.a).toContain(`${plan.name} has custom pricing`)
      expect(first.a).not.toContain(formatPrice(plan.priceMonthly))
    }
    expect(first.a).toContain(`${TRIAL_DAYS}-day trial`)
  })

  it('shows every marked-up question and answer on the page', async () => {
    const { container } = await renderPricing()
    const faq = nodeOfType(graphNodes(container), 'FAQPage')
    const questions = faq.mainEntity as Array<{ name: string; acceptedAnswer: { text: string } }>
    const visible = container.querySelector('#faq')?.textContent ?? ''

    expect(questions.map((q) => q.name)).toEqual(PRICING_FAQ.map((item) => item.q))
    for (const question of questions) {
      expect(visible).toContain(question.name)
      expect(visible).toContain(question.acceptedAnswer.text)
    }
  })
})

describe('pricing page structured data', () => {
  it('links the page, the product and the FAQ into one graph', async () => {
    const { container } = await renderPricing()
    const nodes = graphNodes(container)
    const page = nodeOfType(nodes, 'WebPage')
    const software = nodeOfType(nodes, 'SoftwareApplication')
    const faq = nodeOfType(nodes, 'FAQPage')

    expect(software['@id']).toBe(SOFTWARE_ID)
    expect(page.mainEntity).toEqual({ '@id': SOFTWARE_ID })
    expect(faq['@id']).toBe('https://answerloops.com/pricing#faq')
    expect(page.hasPart).toEqual({ '@id': faq['@id'] })
    expect(faq.isPartOf).toEqual({ '@id': page['@id'] })
  })

  it('describes the product the same way the home page does', async () => {
    const { container } = await renderPricing()
    const software = nodeOfType(graphNodes(container), 'SoftwareApplication')
    expect(software).toMatchObject({
      url: 'https://answerloops.com',
      description: PRODUCT_DESCRIPTION,
    })
  })

  it('offers self-hosting and each publicly priced plan, linked to this page', async () => {
    const { container } = await renderPricing()
    const software = nodeOfType(graphNodes(container), 'SoftwareApplication')
    const offers = software.offers as Array<Record<string, unknown>>

    expect(offers.map((offer) => offer.name)).toEqual(['Self-hosted', ...pricedPlans.map((plan) => plan.name)])
    for (const offer of offers) {
      expect(offer).toMatchObject({
        availability: 'https://schema.org/InStock',
        url: 'https://answerloops.com/pricing',
      })
    }
    expect(software).not.toHaveProperty('aggregateRating')
  })
})
