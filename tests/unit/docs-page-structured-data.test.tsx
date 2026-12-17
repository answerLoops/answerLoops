// @vitest-environment happy-dom
import { renderToStaticMarkup } from 'react-dom/server'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'

/**
 * A docs page's JSON-LD and its visible content must agree. Search engines
 * only credit FAQ structured data whose questions also appear on the page, and
 * a breadcrumb trail is only useful when each step is a real page. These
 * render the real docs page with a stubbed source and read both back.
 */

const { getPage, pageTree } = vi.hoisted(() => ({
  getPage: vi.fn(),
  pageTree: {
    name: 'Docs',
    children: [
      { type: 'page', name: 'What is answerLoops?', url: '/docs/introduction' },
      {
        type: 'folder',
        name: 'Integrations',
        index: { type: 'page', name: 'Integrations', url: '/docs/integrations' },
        children: [{ type: 'page', name: 'Slack', url: '/docs/integrations/slack' }],
      },
      {
        // No index page, so the trail has no URL to give it.
        type: 'folder',
        name: 'Product guide',
        children: [{ type: 'page', name: 'Team', url: '/docs/product/team' }],
      },
    ],
  },
}))

vi.mock('@/lib/docs/source', () => ({ docsSource: { getPage, pageTree } }))
// The docs layout is imported only for its metadata; stub its shell.
vi.mock('fumadocs-ui/provider/next', () => ({ RootProvider: () => null }))
vi.mock('fumadocs-ui/layouts/docs', () => ({ DocsLayout: () => null }))
vi.mock('@/components/logo', () => ({ LogoMark: () => null }))
vi.mock('next/script', () => ({ default: () => null }))
vi.mock('@/mdx-components', () => ({ getMDXComponents: () => ({}) }))
// Blog cross-links are covered in blog-docs-crosslinks-render.test.tsx.
vi.mock('@/lib/blog/crosslinks', () => ({ getPostsForDocsPage: () => ({ primary: [], all: [] }) }))
vi.mock('fumadocs-ui/page', () => ({
  DocsPage: ({ children, toc }: { children: ReactNode; toc: { url: string }[] }) => (
    <main data-toc={toc.map((item) => item.url).join(' ')}>{children}</main>
  ),
  DocsTitle: ({ children }: { children: ReactNode }) => <h1>{children}</h1>,
  DocsDescription: ({ children }: { children: ReactNode }) => <p className="description">{children}</p>,
  DocsBody: ({ children }: { children: ReactNode }) => <div className="body">{children}</div>,
}))

import DocPage, { generateMetadata } from '@/app/docs/[...slug]/page'
import { metadata as docsLayoutMetadata } from '@/app/docs/layout'

const FAQ = [
  { question: 'Does it need a Slack admin?', answer: 'Installing the app needs permission to add apps to the workspace.' },
  { question: 'Can it read private channels?', answer: 'Only channels the bot has been invited to.' },
]

function page(url: string, extra: Record<string, unknown> = {}) {
  return {
    url,
    data: {
      title: 'Slack',
      description: 'Connect Slack to answerLoops.',
      toc: [{ title: 'Install', url: '#install', depth: 2 }],
      body: () => <p>Page body</p>,
      ...extra,
    },
  }
}

type Node = { '@type': string; [key: string]: unknown }

async function render(url: string, extra: Record<string, unknown> = {}) {
  getPage.mockReturnValue(page(url, extra))
  const slug = url.replace('/docs/', '').split('/')
  const markup = renderToStaticMarkup(await DocPage({ params: Promise.resolve({ slug }) }))
  const doc = new DOMParser().parseFromString(markup, 'text/html')
  const graph: Node[] = JSON.parse(doc.querySelector('script[type="application/ld+json"]')!.textContent!)['@graph']
  const find = (type: string) => graph.find((node) => node['@type'] === type)
  return { doc, graph, find }
}

describe('docs page breadcrumbs', () => {
  it('includes each enclosing section that has its own page', async () => {
    const { find } = await render('/docs/integrations/slack')
    const items = find('BreadcrumbList')!.itemListElement as { name: string; item: string }[]
    expect(items.map((item) => [item.name, item.item])).toEqual([
      ['answerLoops', 'https://answerloops.com/'],
      ['Docs', 'https://answerloops.com/docs'],
      ['Integrations', 'https://answerloops.com/docs/integrations'],
      ['Slack', 'https://answerloops.com/docs/integrations/slack'],
    ])
  })

  it('skips a section with no page of its own instead of linking nowhere', async () => {
    const { find } = await render('/docs/product/team', { title: 'Team' })
    const items = find('BreadcrumbList')!.itemListElement as { name: string }[]
    expect(items.map((item) => item.name)).toEqual(['answerLoops', 'Docs', 'Team'])
  })
})

describe('docs page common questions', () => {
  it('shows every question and answer after the page body, and lists the section in the table of contents', async () => {
    const { doc } = await render('/docs/integrations/slack', { faq: FAQ })
    const section = doc.querySelector('section[aria-labelledby="common-questions"]')!
    expect(section.querySelector('h2')?.textContent).toBe('Common questions')
    expect([...section.querySelectorAll('h3')].map((h) => h.textContent)).toEqual(FAQ.map((f) => f.question))
    expect([...section.querySelectorAll('p')].map((p) => p.textContent)).toEqual(FAQ.map((f) => f.answer))
    expect(doc.querySelector('.body p')!.compareDocumentPosition(section) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(doc.querySelector('main')!.getAttribute('data-toc')).toBe('#install #common-questions')
  })

  it('emits a FAQPage node with the same words', async () => {
    const { find } = await render('/docs/integrations/slack', { faq: FAQ })
    expect(find('FAQPage')!.mainEntity).toEqual(
      FAQ.map((f) => ({ '@type': 'Question', name: f.question, acceptedAnswer: { '@type': 'Answer', text: f.answer } })),
    )
  })

  it('renders no section, no FAQPage and no extra contents entry without questions', async () => {
    const { doc, graph } = await render('/docs/integrations/slack')
    expect(doc.querySelector('section[aria-labelledby="common-questions"]')).toBeNull()
    expect(graph.some((node) => node['@type'] === 'FAQPage')).toBe(false)
    expect(doc.querySelector('main')!.getAttribute('data-toc')).toBe('#install')
  })
})

describe('docs page titles', () => {
  it('uses the search title for the article headline and keeps the short title for the trail', async () => {
    const { find } = await render('/docs/integrations/slack', { metaTitle: 'Slack integration for AI support answers' })
    expect(find('TechArticle')!.headline).toBe('Slack integration for AI support answers')
    const items = find('BreadcrumbList')!.itemListElement as { name: string }[]
    expect(items.at(-1)!.name).toBe('Slack')
  })

  it('falls back to the page title for the headline when there is no search title', async () => {
    const { find } = await render('/docs/integrations/slack')
    expect(find('TechArticle')!.headline).toBe('Slack')
  })

  it('prefers the search title in metadata', async () => {
    getPage.mockReturnValue(page('/docs/integrations/slack', { metaTitle: 'Slack integration for AI support answers' }))
    const meta = await generateMetadata({ params: Promise.resolve({ slug: ['integrations', 'slack'] }) })
    expect(meta.title).toBe('Slack integration for AI support answers')
    expect(meta.alternates?.canonical).toBe('/docs/integrations/slack')
  })

  it('adds the site name to every docs page title through the docs layout', () => {
    expect(docsLayoutMetadata.title).toEqual({ template: '%s | answerLoops Docs', default: 'answerLoops docs' })
  })
})

describe('docs page videos', () => {
  it('emits one VideoObject per listed film, in order, linked from the page node', async () => {
    const { graph, find } = await render('/docs/introduction', { videos: ['three-am-docs', 'one-knowledge-base'] })
    const videos = graph.filter((node) => node['@type'] === 'VideoObject')
    expect(videos.map((node) => node['@id'])).toEqual([
      'https://answerloops.com/docs/introduction#video-1',
      'https://answerloops.com/docs/introduction#video-2',
    ])
    expect(find('WebPage')!.video).toEqual(videos.map((node) => ({ '@id': node['@id'] })))
    const film = videos[1]
    expect(film).toMatchObject({
      name: 'One knowledge base for every channel',
      contentUrl: 'https://media.answerloops.com/video/one-knowledge-base.mp4',
      thumbnailUrl: 'https://media.answerloops.com/video/one-knowledge-base-poster.png',
      uploadDate: '2026-12-16',
      isPartOf: { '@id': 'https://answerloops.com/docs/introduction#webpage' },
    })
    expect(film.duration).toMatch(/^PT\d+(\.\d+)?S$/)
    expect(String(film.description).length).toBeGreaterThan(50)
  })

  it('emits no VideoObject and no video link on a page without films', async () => {
    const { graph, find } = await render('/docs/integrations/slack')
    expect(graph.some((node) => node['@type'] === 'VideoObject')).toBe(false)
    expect(find('WebPage')!.video).toBeUndefined()
  })

  it('fails loudly on a film name that is not registered', async () => {
    await expect(render('/docs/introduction', { videos: ['no-such-film'] })).rejects.toThrow(/Unknown demo video "no-such-film"/)
  })
})
