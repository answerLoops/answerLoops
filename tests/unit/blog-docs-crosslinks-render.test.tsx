// @vitest-environment happy-dom
import { renderToStaticMarkup } from 'react-dom/server'
import type { ReactNode } from 'react'
import { describe, expect, it, vi, beforeEach } from 'vitest'

/**
 * The cross-links have to be prominent in both directions: a post opens with
 * a "Set it up" box pointing at its docs page and ends with every docs page
 * it covers, and a docs page opens with its walkthrough post and ends with
 * every post about it. These render both real pages with stubbed lookups.
 */

const { getDocsForPost, getPostsForDocsPage, getBlogPost, getPage } = vi.hoisted(() => ({
  getDocsForPost: vi.fn(),
  getPostsForDocsPage: vi.fn(),
  getBlogPost: vi.fn(),
  getPage: vi.fn(),
}))

vi.mock('@/lib/blog/crosslinks', () => ({ getDocsForPost, getPostsForDocsPage }))
vi.mock('@/lib/blog/posts', () => ({
  getBlogPost,
  getRelatedPosts: () => [],
  getBlogPosts: () => [],
  formatPostDate: (date: string) => date,
}))
vi.mock('@/lib/site', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/lib/site')>()), marketingSiteEnabled: () => true }))
vi.mock('@/components/marketing/newsletter-form', () => ({ NewsletterForm: () => null }))
vi.mock('@/lib/docs/source', () => ({ docsSource: { getPage, pageTree: { name: 'Docs', children: [] } } }))
vi.mock('@/mdx-components', () => ({ getMDXComponents: () => ({}) }))
vi.mock('fumadocs-ui/page', () => ({
  DocsPage: ({ children, toc }: { children: ReactNode; toc: { url: string }[] }) => (
    <main data-toc={toc.map((item) => item.url).join(' ')}>{children}</main>
  ),
  DocsTitle: ({ children }: { children: ReactNode }) => <h1>{children}</h1>,
  DocsDescription: ({ children }: { children: ReactNode }) => <p className="description">{children}</p>,
  DocsBody: ({ children }: { children: ReactNode }) => <div className="body">{children}</div>,
}))
vi.mock('fumadocs-ui/components/callout', () => ({
  Callout: ({ title, children }: { title: string; children: ReactNode }) => (
    <aside className="callout">
      <strong>{title}</strong>
      {children}
    </aside>
  ),
}))
vi.mock('fumadocs-ui/components/card', () => ({
  Cards: ({ children }: { children: ReactNode }) => <div className="cards">{children}</div>,
  Card: ({ href, title, description }: { href: string; title: string; description: string }) => (
    <a className="card" href={href}>
      {title}
      <span>{description}</span>
    </a>
  ),
}))

import BlogPostPage from '@/app/blog/[slug]/page'
import DocPage from '@/app/docs/[...slug]/page'

const SLACK = { url: '/docs/integrations/slack', title: 'Slack', description: 'Connect Slack.' }
const CSAT = { url: '/docs/product/csat', title: 'CSAT', description: undefined }
const POST = { url: '/blog/slack-no-admin-approval', title: 'Slack without admin approval', subtitle: 'Install it yourself.' }
const OTHER = { url: '/blog/dual-agent-review', title: 'Dual-agent review', subtitle: 'Two AIs.' }

beforeEach(() => {
  getBlogPost.mockReturnValue({
    slugs: ['a-post'],
    data: {
      title: 'A post',
      subtitle: 'Sub',
      overview: 'Overview',
      description: 'Description',
      author: 'Author',
      datePublished: '2026-12-12',
      category: 'Guides',
      body: () => <p>Body</p>,
    },
  })
  getPage.mockReturnValue({
    url: '/docs/integrations/slack',
    data: { title: 'Slack', description: 'Connect Slack.', toc: [{ title: 'Install', url: '#install', depth: 2 }], body: () => <p>Page body</p> },
  })
})

async function renderPost() {
  const markup = renderToStaticMarkup(await BlogPostPage({ params: Promise.resolve({ slug: 'a-post' }) }))
  return new DOMParser().parseFromString(markup, 'text/html')
}

async function renderDoc() {
  const markup = renderToStaticMarkup(await DocPage({ params: Promise.resolve({ slug: ['integrations', 'slack'] }) }))
  return new DOMParser().parseFromString(markup, 'text/html')
}

const follows = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)

describe('blog post → docs', () => {
  it('puts a "Set it up" box for the first docs page between the overview and the article', async () => {
    getDocsForPost.mockReturnValue([SLACK, CSAT])
    const doc = await renderPost()
    const box = doc.querySelector('.marketing-post-setup')!
    expect(box.getAttribute('aria-label')).toBe('Set it up in the docs')
    expect(box.querySelector('a')!.getAttribute('href')).toBe('/docs/integrations/slack')
    expect(box.querySelector('a')!.textContent).toBe('Slack in the docs →')
    expect(box.querySelector('p')!.textContent).toBe('Connect Slack.')
    expect(follows(doc.querySelector('.marketing-post-overview')!, box)).toBe(true)
    expect(follows(box, doc.querySelector('article')!)).toBe(true)
  })

  it('lists every docs page under "In the docs" after the article and before the questions', async () => {
    getDocsForPost.mockReturnValue([SLACK, CSAT])
    const doc = await renderPost()
    const section = doc.querySelector('.marketing-post-docs')!
    expect(section.querySelector('h2')!.textContent).toBe('In the docs')
    expect([...section.querySelectorAll('a')].map((a) => a.getAttribute('href'))).toEqual([SLACK.url, CSAT.url])
    // A page without a description gets no empty paragraph.
    expect(section.querySelectorAll('p')).toHaveLength(1)
    expect(follows(doc.querySelector('article')!, section)).toBe(true)
  })

  it('renders neither block when the post names no docs pages', async () => {
    getDocsForPost.mockReturnValue([])
    const doc = await renderPost()
    expect(doc.querySelector('.marketing-post-setup')).toBeNull()
    expect(doc.querySelector('.marketing-post-docs')).toBeNull()
  })

  it('gives the "Set it up" box no empty paragraph when the first docs page has no description', async () => {
    getDocsForPost.mockReturnValue([CSAT, SLACK])
    const doc = await renderPost()
    const box = doc.querySelector('.marketing-post-setup')!
    expect(box.querySelector('a')!.textContent).toBe('CSAT in the docs →')
    expect(box.querySelector('p')).toBeNull()
  })

  it('points the "Set it up" link and the first "In the docs" link at the same page, using the url as given', async () => {
    const odd = { url: '/docs/integrations/slack#install', title: 'Slack', description: 'Connect Slack.' }
    getDocsForPost.mockReturnValue([odd, CSAT])
    const doc = await renderPost()
    const setupHref = doc.querySelector('.marketing-post-setup a')!.getAttribute('href')
    const firstListed = doc.querySelector('.marketing-post-docs a')!.getAttribute('href')
    expect(setupHref).toBe(odd.url)
    expect(firstListed).toBe(setupHref)
  })

  it('places "In the docs" before the post\'s common questions', async () => {
    getDocsForPost.mockReturnValue([SLACK])
    const post = getBlogPost()
    getBlogPost.mockReturnValue({ ...post, data: { ...post.data, faq: [{ question: 'Q?', answer: 'A.' }] } })
    const doc = await renderPost()
    const faq = doc.querySelector('.marketing-post-faq')!
    expect(faq).not.toBeNull()
    expect(follows(doc.querySelector('.marketing-post-docs')!, faq)).toBe(true)
  })
})

describe('docs page → blog', () => {
  it('opens with a walkthrough box for each post that names this page first', async () => {
    getPostsForDocsPage.mockReturnValue({ primary: [POST], all: [POST, OTHER] })
    const doc = await renderDoc()
    const callouts = doc.querySelectorAll('.callout')
    expect(callouts).toHaveLength(1)
    expect(callouts[0].querySelector('strong')!.textContent).toBe('Read the walkthrough')
    expect(callouts[0].querySelector('a')!.getAttribute('href')).toBe(POST.url)
    expect(callouts[0].textContent).toContain(POST.subtitle)
    // Above the page body.
    expect(follows(callouts[0], doc.querySelector('.body > p')!)).toBe(true)
  })

  it('ends with every post about the page under "From the blog", listed in the table of contents', async () => {
    getPostsForDocsPage.mockReturnValue({ primary: [POST], all: [POST, OTHER] })
    const doc = await renderDoc()
    const section = doc.querySelector('section[aria-labelledby="from-the-blog"]')!
    expect(section.querySelector('h2')!.textContent).toBe('From the blog')
    expect([...section.querySelectorAll('a.card')].map((a) => a.getAttribute('href'))).toEqual([POST.url, OTHER.url])
    expect(follows(doc.querySelector('.body > p')!, section)).toBe(true)
    expect(doc.querySelector('main')!.getAttribute('data-toc')).toBe('#install #from-the-blog')
  })

  it('lists a post with no walkthrough box when it names this page but not first', async () => {
    getPostsForDocsPage.mockReturnValue({ primary: [], all: [OTHER] })
    const doc = await renderDoc()
    expect(doc.querySelector('.callout')).toBeNull()
    expect(doc.querySelectorAll('section[aria-labelledby="from-the-blog"] a.card')).toHaveLength(1)
  })

  it('renders one walkthrough box per primary post, in the order given', async () => {
    getPostsForDocsPage.mockReturnValue({ primary: [POST, OTHER], all: [POST, OTHER] })
    const doc = await renderDoc()
    const callouts = [...doc.querySelectorAll('.callout')]
    expect(callouts.map((c) => c.querySelector('a')!.getAttribute('href'))).toEqual([POST.url, OTHER.url])
    expect(callouts.every((c) => follows(c, doc.querySelector('.body > p')!))).toBe(true)
  })

  it('puts "From the blog" before the common questions, in the page and in the table of contents', async () => {
    getPostsForDocsPage.mockReturnValue({ primary: [], all: [OTHER] })
    const page = getPage()
    getPage.mockReturnValue({ ...page, data: { ...page.data, faq: [{ question: 'Q?', answer: 'A.' }] } })
    const doc = await renderDoc()
    const blog = doc.querySelector('section[aria-labelledby="from-the-blog"]')!
    const faq = doc.querySelector('section[aria-labelledby="common-questions"]')!
    expect(faq).not.toBeNull()
    expect(follows(blog, faq)).toBe(true)
    expect(doc.querySelector('main')!.getAttribute('data-toc')).toBe('#install #from-the-blog #common-questions')
  })

  it('keeps the questions entry in the table of contents when no post names the page', async () => {
    getPostsForDocsPage.mockReturnValue({ primary: [], all: [] })
    const page = getPage()
    getPage.mockReturnValue({ ...page, data: { ...page.data, faq: [{ question: 'Q?', answer: 'A.' }] } })
    const doc = await renderDoc()
    expect(doc.querySelector('main')!.getAttribute('data-toc')).toBe('#install #common-questions')
  })

  it('adds nothing when no post names the page', async () => {
    getPostsForDocsPage.mockReturnValue({ primary: [], all: [] })
    const doc = await renderDoc()
    expect(doc.querySelector('.callout')).toBeNull()
    expect(doc.querySelector('section[aria-labelledby="from-the-blog"]')).toBeNull()
    expect(doc.querySelector('main')!.getAttribute('data-toc')).toBe('#install')
  })
})
