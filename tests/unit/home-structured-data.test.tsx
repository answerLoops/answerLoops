// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, within } from '@testing-library/react'

vi.mock('next/navigation', () => ({
  redirect: vi.fn(),
  usePathname: () => '/',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}))

import LandingPage from '@/app/page'
import { PageSchema } from '@/components/marketing/page-schema'
import { HOME_INTRO, ORGANIZATION_ID, PRODUCT_HEADLINE } from '@/lib/site-identity'
import { ORDERED_PLANS, TRIAL_DAYS } from '@/lib/billing/plans'
import { MARKETED_CHANNELS } from '@/lib/marketing/channels'
import { isCustomPriced } from '@/lib/marketing/pricing'
import * as diagnosticConfig from '@/lib/marketing/diagnostic/config'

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

beforeEach(() => {
  vi.stubEnv('DEPLOYMENT_MODE', 'cloud')
  // The page's chat launcher asks the app for its config; nothing here needs it.
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 404 })))
})

afterEach(() => {
  cleanup()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('home page structured data', () => {
  it('links the page, the product and the FAQ into one graph', () => {
    const { container } = render(<LandingPage />)
    const nodes = graphNodes(container)

    const page = nodeOfType(nodes, 'WebPage')
    const software = nodeOfType(nodes, 'SoftwareApplication')
    const faq = nodeOfType(nodes, 'FAQPage')

    expect(software['@id']).toBe('https://answerloops.com/#software')
    expect(software.url).toBe('https://answerloops.com')
    expect(software.provider).toEqual({ '@id': ORGANIZATION_ID })
    expect(page.mainEntity).toEqual({ '@id': software['@id'] })

    expect(faq['@id']).toBe('https://answerloops.com/#faq')
    expect(page.hasPart).toEqual({ '@id': faq['@id'] })
    expect(faq.isPartOf).toEqual({ '@id': page['@id'] })
  })

  it('marks up only the questions the page shows', () => {
    const { container } = render(<LandingPage />)
    const faq = nodeOfType(graphNodes(container), 'FAQPage')
    const questions = (faq.mainEntity as Array<{ name: string; acceptedAnswer: { text: string } }>)

    // Each visible answer, its paragraphs read in order as one text.
    const shown = [...container.querySelectorAll('#faq details')].map((item) => ({
      question: item.querySelector('summary')?.textContent ?? '',
      answer: [...item.querySelectorAll('p')].map((p) => p.textContent).join(' '),
    }))

    expect(questions.length).toBeGreaterThan(0)
    expect(questions.map((q) => ({ question: q.name, answer: q.acceptedAnswer.text }))).toEqual(shown)
  })
})

describe('home page copy', () => {
  it('splits the AI provider answer into short paragraphs that open with a direct answer', () => {
    const { container } = render(<LandingPage />)
    const item = [...container.querySelectorAll('#faq details')].find(
      (d) => d.querySelector('summary')?.textContent === 'Do I need an AI provider account?',
    )
    const paragraphs = [...(item?.querySelectorAll('p') ?? [])].map((p) => p.textContent ?? '')

    expect(paragraphs.length).toBeGreaterThan(1)
    expect(paragraphs[0]).toMatch(/^No\. /)
    for (const paragraph of paragraphs) {
      expect(paragraph.split(/\s+/).length, paragraph).toBeLessThan(60)
    }
  })

  it('says the trial note once, under the hero button', () => {
    const { container } = render(<LandingPage />)
    const note = container.querySelector('.marketing-home-hero .marketing-note')
    expect(note?.textContent).toBe(`${TRIAL_DAYS} days free. No credit card required.`)
    const midCta = container.querySelector('.mid-cta')?.textContent ?? ''
    expect(midCta).toContain('review the first drafts before anything is sent')
    expect(container.querySelector('.marketing-cta a[href]')).not.toBeNull()
  })

  it('keeps the meta description within 170 characters', async () => {
    const { metadata } = await import('@/app/page')
    const description = String(metadata.description)
    expect(description.length).toBeGreaterThanOrEqual(50)
    expect(description.length).toBeLessThanOrEqual(170)
    expect(metadata.openGraph?.description).toBe(description)
  })
})

describe('home page structured data facts', () => {
  it('offers one report action inside the report form and one product action alongside it', () => {
    vi.spyOn(diagnosticConfig, 'communityDiagnosticEnabled').mockReturnValue(true)
    const { container } = render(<LandingPage />)
    const hero = within(container.querySelector('.marketing-home-hero') as HTMLElement)
    expect(hero.getAllByRole('link').map((link) => link.textContent)).not.toContain('Get your response report')
    expect(hero.getByRole('link', { name: 'Start free trial' })).toBeTruthy()
    const submit = hero.getByRole('button', { name: 'Get my response report' })
    expect(submit.getAttribute('form')).toBe('diagnostic-form')
    expect(hero.getByRole('combobox', { name: 'Community platform' })).toBeTruthy()
  })

  it('puts the time-savings calculator in the hero, followed by the channel band', () => {
    const { container } = render(<LandingPage />)
    const hero = container.querySelector('.marketing-home-hero')!
    const buttons = [...hero.querySelectorAll('.marketing-actions a')]
    expect(buttons.map((a) => a.textContent?.trim())).toEqual(['Start free trial'])
    expect(hero.querySelector('#time-savings')).not.toBeNull()
    expect(hero.querySelector('video')).toBeNull()
    // The 3 AM film is not on the home page; the docs and blog still use it.
    expect(container.querySelector('video')).toBeNull()
    // The loop diagram moved to the docs; under the hero is the channel band.
    expect(container.querySelector('.loop-overview')).toBeNull()
    const band = container.querySelector('.home-channels')!
    expect(band.previousElementSibling).toBe(hero)
    const channels = [...band.querySelectorAll('#integrations a')]
    expect(channels.map((a) => a.textContent)).toEqual(MARKETED_CHANNELS.map((c) => c.name))
    expect(channels.map((a) => a.getAttribute('href'))).toEqual(MARKETED_CHANNELS.map((c) => c.href))
  })

  it('names the page with its visible headline, accenting the benefit', () => {
    const { container } = render(<LandingPage />)
    const page = nodeOfType(graphNodes(container), 'WebPage')
    expect(page.name).toBe(PRODUCT_HEADLINE)
    expect(container.querySelector('h1')?.textContent).toBe(PRODUCT_HEADLINE)
    expect(container.querySelector('h1 em')?.textContent).toBe('Get your time back.')
  })

  it('names the product in the first line under the headline', () => {
    const { container } = render(<LandingPage />)
    const intro = container.querySelector('.marketing-home-hero .marketing-intro')?.textContent
    expect(intro).toBe(HOME_INTRO)
    expect(intro?.startsWith('answerLoops ')).toBe(true)
  })

  it('gives the home page no breadcrumb trail, since it is the root of every trail', () => {
    const { container } = render(<LandingPage />)
    const nodes = graphNodes(container)
    expect(nodes.filter((node) => node['@type'] === 'BreadcrumbList')).toHaveLength(0)
    expect(nodeOfType(nodes, 'WebPage')).not.toHaveProperty('breadcrumb')
  })

  it('offers each publicly priced plan as an available monthly subscription', () => {
    const { container } = render(<LandingPage />)
    const software = nodeOfType(graphNodes(container), 'SoftwareApplication')
    const offers = software.offers as Array<Record<string, unknown>>
    const priced = ORDERED_PLANS.filter((plan) => !isCustomPriced(plan.id))

    expect(offers.map((offer) => offer.name)).toEqual(priced.map((plan) => plan.name))
    offers.forEach((offer, index) => {
      const price = (priced[index].priceMonthly / 100).toString()
      expect(offer).toMatchObject({
        price,
        priceCurrency: 'USD',
        availability: 'https://schema.org/InStock',
        url: 'https://answerloops.com/pricing',
        priceSpecification: { price, priceCurrency: 'USD', billingDuration: 'P1M' },
      })
    })
  })

  it('makes no rating claim, since there are no published reviews to back one', () => {
    const { container } = render(<LandingPage />)
    const software = nodeOfType(graphNodes(container), 'SoftwareApplication')
    expect(software).not.toHaveProperty('aggregateRating')
    expect(software).not.toHaveProperty('review')
  })

  it('emits only JSON that parses, and no node without a type', () => {
    const { container } = render(<LandingPage />)
    const blocks = [...container.querySelectorAll('script[type="application/ld+json"]')]
    expect(blocks.length).toBeGreaterThan(0)
    for (const block of blocks) expect(() => JSON.parse(block.textContent ?? '')).not.toThrow()
    for (const node of graphNodes(container)) expect(node['@type']).toBeTruthy()
  })
})

describe('PageSchema', () => {
  it('keeps a two-step breadcrumb trail on an inner page', () => {
    const { container } = render(<PageSchema name="answerLoops pricing" description="Plans" path="/pricing" />)
    const nodes = graphNodes(container)
    const trail = nodeOfType(nodes, 'BreadcrumbList')
    expect(trail.itemListElement).toEqual([
      { '@type': 'ListItem', position: 1, name: 'answerLoops', item: 'https://answerloops.com/' },
      { '@type': 'ListItem', position: 2, name: 'answerLoops pricing', item: 'https://answerloops.com/pricing' },
    ])
    expect(nodeOfType(nodes, 'WebPage').breadcrumb).toEqual({ '@id': trail['@id'] })
  })

  it('leaves mainEntity and hasPart off a page that sets neither', () => {
    const { container } = render(<PageSchema name="Pricing" description="Plans" path="/pricing" />)
    const page = nodeOfType(graphNodes(container), 'WebPage')
    expect(page).not.toHaveProperty('mainEntity')
    expect(page).not.toHaveProperty('hasPart')
  })
})

describe('home page metadata', () => {
  it('names the product in the title and description', async () => {
    const { metadata } = await import('@/app/page')
    expect(String(metadata.title)).toMatch(/^answerLoops: /)
    expect(metadata.description).toMatch(/^answerLoops answers questions/)
    expect(metadata.openGraph?.title).toBe(metadata.title)
    expect(metadata.twitter?.description).toBe(metadata.description)
  })
})
