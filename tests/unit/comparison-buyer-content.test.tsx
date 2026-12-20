// @vitest-environment happy-dom
/// <reference types="vite/client" />
import { existsSync } from 'node:fs'
import type { Metadata } from 'next'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { render, within } from '@testing-library/react'
import { COMPARISONS } from '@/lib/marketing/comparisons'
import { COMPARISON_BUYER_CONTENT, getComparisonBuyerContent } from '@/lib/marketing/comparison-buyer-content'

vi.mock('@/components/marketing/layout', () => ({
  MarketingPage: ({ children }: { children: ReactNode }) => <main>{children}</main>,
  PageHero: ({ title, children, aside }: { title: string; children: ReactNode; aside?: ReactNode }) => <section><h1>{title}</h1>{children}{aside}</section>,
  TrialCta: () => null,
}))

vi.mock('@/lib/site', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/site')>(),
  marketingSiteEnabled: () => true,
}))

const pages = import.meta.glob<{ metadata: Metadata; default: () => ReactNode }>('../../app/vs/*/page.tsx', { eager: true })

function proofExists(href: string) {
  const url = new URL(href, 'https://answerloops.com')
  if (url.hostname !== 'answerloops.com') return url.protocol === 'https:'
  const path = decodeURIComponent(url.pathname).replace(/^\//, '').replace(/\/$/, '')
  if (path === '') return existsSync('app/page.tsx')
  const docPath = path.replace(/^docs\//, '')
  return [`app/${path}/page.tsx`, `content/docs/${docPath}.mdx`, `content/docs/${docPath}/index.mdx`, `content/docs/${docPath}.md`, `public/${path}`].some(existsSync)
}

describe('buyer comparison content', () => {
  it('covers every registered comparison once, with unique titles and descriptions', () => {
    const slugs = COMPARISONS.map(c => c.slug)
    expect(Object.keys(COMPARISON_BUYER_CONTENT).sort()).toEqual([...slugs].sort())
    expect(Object.keys(pages).length).toBe(slugs.length)
    const data = slugs.map(slug => getComparisonBuyerContent(slug)!)
    for (const field of ['title', 'description', 'directAnswer'] as const) {
      expect(new Set(data.map(c => c[field])).size).toBe(slugs.length)
    }
    expect(getComparisonBuyerContent('unknown-slug')).toBeUndefined()
  })

  it.each(COMPARISONS)('$slug renders matching metadata, distinct reasons, and working proof paths', ({ slug, name }) => {
    const buyer = getComparisonBuyerContent(slug)!
    const page = pages[`../../app/vs/${slug}/page.tsx`]
    expect(page.metadata.title).toBe(buyer.title)
    expect(page.metadata.description).toBe(buyer.description)
    expect(page.metadata.alternates?.canonical).toBe(`/vs/${slug}`)
    expect(page.metadata.openGraph).toMatchObject({ title: buyer.title, description: buyer.description, url: `/vs/${slug}` })
    expect(page.metadata.twitter).toMatchObject({ title: buyer.title, description: buyer.description })
    expect(buyer.reasons).toHaveLength(3)
    expect(buyer.questions.length).toBeGreaterThan(0)
    for (const item of [...buyer.reasons, ...buyer.questions]) {
      if (item.proof) {
        expect(proofExists(item.proof.href), `${slug}: ${item.proof.href}`).toBe(true)
        expect(item.proof.label.trim()).not.toBe('')
      }
    }
    const { container } = render(page.default())
    const root = within(container)
    expect(root.getByRole('heading', { level: 1 }).textContent).toBe(buyer.title.replace(/\s*\|\s*answerLoops$/i, ''))
    expect(root.getByText(buyer.directAnswer)).toBeTruthy()
    const reasons = root.getByRole('region', { name: `Why choose answerLoops over ${name}?` })
    for (const reason of buyer.reasons) {
      expect(within(reasons).getByRole('heading', { name: reason.title })).toBeTruthy()
      expect(within(reasons).getByText(reason.body)).toBeTruthy()
      expect(within(reasons).getByRole('link', { name: reason.proof.label })).toHaveAttribute('href', reason.proof.href)
    }
    const table = root.getByRole('table')
    expect(reasons.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    // Visible buyer answers must match machine-readable FAQ text.
    const graph = JSON.parse(container.querySelector('script[type="application/ld+json"]')!.textContent!)['@graph']
    const faq = graph.find((node: { '@type': string }) => node['@type'] === 'FAQPage').mainEntity
    const section = root.getByRole('region', { name: `Questions to ask before switching from ${name}` })
    const renderedFaq = within(section).getAllByRole('heading', { level: 3 })
    expect(faq.map((q: { name: string }) => q.name)).toEqual(renderedFaq.map(h => h.textContent))
    for (const item of faq) {
      const heading = within(section).getByRole('heading', { name: item.name, level: 3 })
      expect(heading.parentElement).toHaveTextContent(item.acceptedAnswer.text)
    }
  })
})
