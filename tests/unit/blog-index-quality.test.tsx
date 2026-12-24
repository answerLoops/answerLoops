// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/react'

vi.mock('next/navigation', () => ({
  notFound: vi.fn(),
  redirect: vi.fn(),
  usePathname: () => '/blog',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}))

// The real posts come from the MDX content collection, which the test
// environment does not compile. Three stand-ins cover the featured post and
// the card grid.
const { POSTS } = vi.hoisted(() => ({
  POSTS: [
    ['local-model', 'Run a bot on a local model', 'What it took to run the pipeline offline.', '2026-11-13'],
    ['discourse-api', 'Answer Discourse questions', 'Connecting a forum through its API.', '2026-11-12'],
    ['reusable-knowledge', 'Reuse support answers', 'Turning resolved questions into articles.', '2026-10-20'],
  ].map(([slug, title, description, datePublished]) => ({
    url: `/blog/${slug}`,
    data: { title, description, datePublished, author: 'A. Writer' },
  })),
}))
vi.mock('@/lib/blog/posts', () => ({
  getBlogPosts: () => POSTS,
  formatPostDate: (date: string) => date,
}))

import BlogIndexPage, { metadata } from '@/app/blog/page'

const getBlogPosts = () => POSTS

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

/** WCAG relative luminance contrast between two #rrggbb colours. */
function contrast(a: string, b: string): number {
  const lum = (hex: string) => {
    const [r, g, bl] = [1, 3, 5].map((i) => {
      const c = parseInt(hex.slice(i, i + 2), 16) / 255
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl
  }
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

beforeEach(() => {
  vi.stubEnv('DEPLOYMENT_MODE', 'cloud')
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 404 })))
})

afterEach(() => {
  cleanup()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('blog index subject', () => {
  it('names the blog in the title, the H1 and the schema', () => {
    const { container } = render(<BlogIndexPage />)
    const h1 = container.querySelector('h1')?.textContent ?? ''
    const page = nodeOfType(graphNodes(container), 'CollectionPage')

    expect(metadata.title).toBe('answerLoops blog')
    expect(h1).toBe('The answerLoops blog: better support for growing communities')
    expect(h1).toContain(String(metadata.title))
    expect(page.name).toBe(metadata.title)
  })
})

describe('blog index structured data', () => {
  it('describes the blog as the page subject, listing each post as its card shows it', () => {
    const { container } = render(<BlogIndexPage />)
    const nodes = graphNodes(container)
    const page = nodeOfType(nodes, 'CollectionPage')
    const blog = nodeOfType(nodes, 'Blog')
    const posts = getBlogPosts()
    const listed = blog.blogPost as Array<Record<string, unknown>>
    const visible = container.textContent ?? ''

    expect(page.mainEntity).toEqual({ '@id': blog['@id'] })
    expect(listed).toHaveLength(posts.length)
    listed.forEach((entry, index) => {
      const post = posts[index]
      expect(entry).toMatchObject({
        '@id': `https://answerloops.com${post.url}#article`,
        headline: post.data.title,
        url: `https://answerloops.com${post.url}`,
        datePublished: post.data.datePublished,
      })
      expect(visible).toContain(post.data.title)
      expect(visible).toContain(post.data.description)
    })
  })
})

describe('blog index images', () => {
  it('serves each post image resized for its slot, not at full size', () => {
    const { container } = render(<BlogIndexPage />)
    const covers = [...container.querySelectorAll('img')].filter((img) =>
      decodeURIComponent(img.getAttribute('src') ?? '').includes('opengraph-image'),
    )

    expect(covers.length).toBe(getBlogPosts().length)
    for (const img of covers) {
      expect(img.getAttribute('src')).toMatch(/^\/_next\/image\?/)
      expect(img.getAttribute('srcset')).toMatch(/ 384w/)
      expect(img.getAttribute('sizes')).toMatch(/vw$/)
    }
  })
})

describe('marketing readability', () => {
  it('keeps post bylines and dates at 14px or more', () => {
    const base = readFileSync('components/marketing/marketing-site.css', 'utf8')
    const theme = readFileSync('components/marketing/marketing-theme.css', 'utf8')
    expect(base).toMatch(/\.marketing-meta \{[^}]*font-size: 0\.875rem;/)
    expect(theme).toMatch(/\.marketing-post-card \.marketing-meta \{[^}]*font-size: 0\.875rem;/)
  })

  it('draws the header wordmark teal at 4.5:1 or more on the header background', () => {
    const chrome = readFileSync('components/marketing/chrome.tsx', 'utf8')
    const teal = chrome.match(/answer<span className="text-\[(#[0-9a-f]{6})\]">Loops<\/span>/)?.[1]
    expect(teal).toBeDefined()
    // The translucent header over the page background renders as #eff2f6 on phones.
    expect(contrast(teal!, '#eff2f6')).toBeGreaterThanOrEqual(4.5)
  })
})
