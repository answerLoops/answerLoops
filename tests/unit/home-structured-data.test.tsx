// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/react'

vi.mock('next/navigation', () => ({
  redirect: vi.fn(),
  usePathname: () => '/',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}))

import LandingPage from '@/app/page'
import { PageSchema } from '@/components/marketing/page-schema'
import { ORGANIZATION_ID } from '@/lib/site-identity'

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

    expect(questions.length).toBeGreaterThan(0)
    const visible = container.querySelector('#faq')?.textContent ?? ''
    for (const question of questions) {
      expect(visible).toContain(question.name)
      expect(visible).toContain(question.acceptedAnswer.text)
    }
  })
})

describe('PageSchema', () => {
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
