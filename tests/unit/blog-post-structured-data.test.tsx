// @vitest-environment happy-dom
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import BlogPostPage from '@/app/blog/[slug]/page'

const { getBlogPost } = vi.hoisted(() => ({ getBlogPost: vi.fn() }))

vi.mock('@/lib/blog/posts', () => ({
  getBlogPost,
  getRelatedPosts: () => [],
  getBlogPosts: () => [],
  formatPostDate: (date: string) => date,
}))
vi.mock('@/lib/site', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/lib/site')>()), marketingSiteEnabled: () => true }))
vi.mock('@/components/marketing/newsletter-form', () => ({ NewsletterForm: () => null }))

const FAQ = [
  { question: 'Can the AI answer at night?', answer: 'Yes, when the answer clears your threshold.' },
  { question: 'Does it post without approval?', answer: 'Not unless you turn automatic replies on.' },
]

function post(faq?: typeof FAQ, video?: string) {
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
    },
    slugs: ['a-post'],
  }
}

async function render(faq?: typeof FAQ, video?: string) {
  getBlogPost.mockReturnValue(post(faq, video))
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

  it('adds no VideoObject for a post without a film or with an unknown one', async () => {
    for (const video of [undefined, 'no-such-film']) {
      const { graph } = await render(undefined, video)
      expect(graph.some((node: { '@type': string }) => node['@type'] === 'VideoObject')).toBe(false)
    }
  })
})
