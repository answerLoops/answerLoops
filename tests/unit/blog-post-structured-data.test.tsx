// @vitest-environment happy-dom
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import BlogPostPage, { generateMetadata } from '@/app/blog/[slug]/page'

const { getBlogPost } = vi.hoisted(() => ({ getBlogPost: vi.fn() }))

vi.mock('@/lib/blog/posts', () => ({
  getBlogPost,
  getRelatedPosts: () => [],
  getBlogPosts: () => [],
  formatPostDate: (date: string) => date,
}))
vi.mock('@/lib/site', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/lib/site')>()), marketingSiteEnabled: () => true }))
vi.mock('@/components/marketing/newsletter-form', () => ({ NewsletterForm: () => null }))
// Docs cross-links are covered in blog-docs-crosslinks-render.test.tsx.
vi.mock('@/lib/blog/crosslinks', () => ({ getDocsForPost: () => [] }))

const FAQ = [
  { question: 'Can the AI answer at night?', answer: 'Yes, when the answer clears your threshold.' },
  { question: 'Does it post without approval?', answer: 'Not unless you turn automatic replies on.' },
]

function post(faq?: typeof FAQ, video?: string, extra: Record<string, unknown> = {}) {
  return {
    data: {
      title: 'A post',
      subtitle: 'Sub',
      overview: 'Overview',
      description: 'Description',
      author: 'Author',
      datePublished: '2026-12-12',
      category: 'Guides',
      faq,
      video,
      body: () => <p>Body</p>,
      ...extra,
    },
    slugs: ['a-post'],
  }
}

async function render(faq?: typeof FAQ, video?: string, extra: Record<string, unknown> = {}) {
  getBlogPost.mockReturnValue(post(faq, video, extra))
  const page = await BlogPostPage({ params: Promise.resolve({ slug: 'a-post' }) })
  const markup = renderToStaticMarkup(page)
  const doc = new DOMParser().parseFromString(markup, 'text/html')
  const graph = JSON.parse(doc.querySelector('script[type="application/ld+json"]')!.textContent!)['@graph']
  return { doc, graph }
}

// Search engines only credit FAQ structured data whose questions and answers
// are also visible on the page, so the two must come from the same list.
describe('blog post common questions', () => {
  it('shows every question and answer after the article, in order', async () => {
    const { doc } = await render(FAQ)
    const section = doc.querySelector('.marketing-post-faq')!
    expect(section.querySelector('h2')?.textContent).toBe('Common questions')
    expect([...section.querySelectorAll('h3')].map((h) => h.textContent)).toEqual(FAQ.map((f) => f.question))
    expect([...section.querySelectorAll('p')].map((p) => p.textContent)).toEqual(FAQ.map((f) => f.answer))
    // After the article body, not before it.
    expect(doc.querySelector('article')!.compareDocumentPosition(section) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('adds a FAQPage node with the same words, linked to the article', async () => {
    const { graph } = await render(FAQ)
    const faqPage = graph.find((node: { '@type': string }) => node['@type'] === 'FAQPage')
    expect(faqPage.isPartOf).toEqual({ '@id': expect.stringMatching(/\/blog\/a-post#article$/) })
    expect(faqPage.mainEntity).toEqual(
      FAQ.map((f) => ({ '@type': 'Question', name: f.question, acceptedAnswer: { '@type': 'Answer', text: f.answer } })),
    )
  })

  it('renders no section and no FAQPage for a post without questions', async () => {
    const { doc, graph } = await render(undefined)
    expect(doc.querySelector('.marketing-post-faq')).toBeNull()
    expect(graph.some((node: { '@type': string }) => node['@type'] === 'FAQPage')).toBe(false)
  })
})

// A film embedded in a post is its main asset; without a VideoObject it can
// never show up as a video result.
describe('blog post video structured data', () => {
  it('describes the embedded film with its file, poster and length', async () => {
    const { graph } = await render(undefined, 'three-am')
    const video = graph.find((node: { '@type': string }) => node['@type'] === 'VideoObject')
    expect(video).toMatchObject({
      name: 'Answering a community question at 3 AM',
      contentUrl: 'https://media.answerloops.com/video/three-am.mp4',
      thumbnailUrl: 'https://media.answerloops.com/video/three-am-poster.png',
      duration: 'PT58S',
      uploadDate: '2026-12-12',
      isPartOf: { '@id': expect.stringMatching(/\/blog\/a-post#article$/) },
    })
    expect(video.description.length).toBeGreaterThan(0)
  })

  it('adds no VideoObject for a post without a film', async () => {
    const { graph } = await render(undefined, undefined)
    expect(graph.some((node: { '@type': string }) => node['@type'] === 'VideoObject')).toBe(false)
  })

  // A misspelled film name would otherwise drop the video from the post's
  // structured data and the sitemap without anyone noticing.
  it('fails loudly on a film name that is not registered', async () => {
    await expect(render(undefined, 'no-such-film')).rejects.toThrow(/Unknown demo video "no-such-film"/)
  })
})

describe('blog post article structured data', () => {
  const extra = {
    coverImage: '/blog/a-post/opengraph-image',
    coverImageAlt: 'A cover',
    tags: ['confidence-review', 'community-platforms'],
    dateModified: '2026-12-20',
  }

  it('describes the post fully and links it into the blog and its breadcrumb trail', async () => {
    const { graph } = await render(undefined, undefined, extra)
    const article = graph.find((node: { '@type': string }) => node['@type'] === 'BlogPosting')
    // Search engines ignore relative image URLs in structured data.
    expect(article.image).toEqual({
      '@type': 'ImageObject',
      url: 'https://answerloops.com/blog/a-post/opengraph-image',
      width: 1200,
      height: 630,
      caption: 'A cover',
    })
    expect(article).toMatchObject({
      alternativeHeadline: 'Sub',
      abstract: 'Overview',
      articleSection: 'Guides',
      keywords: 'confidence-review, community-platforms',
      inLanguage: 'en',
      dateModified: '2026-12-20',
    })
    expect(article.isPartOf).toContainEqual({ '@id': 'https://answerloops.com/blog#blog' })

    const crumbs = graph.find((node: { '@type': string }) => node['@type'] === 'BreadcrumbList')
    expect(article.mainEntityOfPage.breadcrumb).toEqual({ '@id': crumbs['@id'] })
    expect(crumbs.itemListElement.map((c: { name: string; item: string; position: number }) => [c.position, c.name, c.item])).toEqual([
      [1, 'answerLoops', 'https://answerloops.com'],
      [2, 'Blog', 'https://answerloops.com/blog'],
      [3, 'A post', 'https://answerloops.com/blog/a-post'],
    ])
  })

  it('shows the updated date only when the post was revised', async () => {
    const revised = await render(undefined, undefined, extra)
    expect(revised.doc.querySelector('.marketing-meta')?.textContent).toContain('Updated 2026-12-20')
    const original = await render(undefined, undefined, {})
    expect(original.doc.querySelector('.marketing-meta')?.textContent).not.toContain('Updated')
  })

  it('marks the post as an article for link previews, with its dates and author', async () => {
    getBlogPost.mockReturnValue(post(undefined, undefined, extra))
    const metadata = await generateMetadata({ params: Promise.resolve({ slug: 'a-post' }) })
    expect(metadata.openGraph).toMatchObject({
      type: 'article',
      publishedTime: '2026-12-12',
      modifiedTime: '2026-12-20',
      authors: ['Author'],
      section: 'Guides',
      tags: ['confidence-review', 'community-platforms'],
    })
  })
})
