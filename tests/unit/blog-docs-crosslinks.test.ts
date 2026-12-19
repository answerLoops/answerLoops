import { describe, it, expect, vi } from 'vitest'
import fs from 'fs'
import path from 'path'

// The blog and the docs link to each other through one list: each post's
// `docs` frontmatter. These tests pin the lookup in both directions against a
// small fixture, then check the real posts so a renamed or moved docs page
// can't leave a post pointing at nothing.

const { posts, docsPages } = vi.hoisted(() => ({
  posts: [
    { slugs: ['newest'], data: { title: 'Newest', subtitle: 'N', datePublished: '2026-03-01', docs: ['/docs/integrations/slack', '/docs/product/tickets'] } },
    { slugs: ['middle'], data: { title: 'Middle', subtitle: 'M', datePublished: '2026-02-01', docs: ['/docs/product/tickets', '/docs/gone'] } },
    { slugs: ['oldest'], data: { title: 'Oldest', subtitle: 'O', datePublished: '2026-01-01', docs: ['/docs/integrations'] } },
  ],
  docsPages: {
    'integrations/slack': { url: '/docs/integrations/slack', data: { title: 'Slack', description: 'Connect Slack.' } },
    'product/tickets': { url: '/docs/product/tickets', data: { title: 'Tickets', description: 'The ticket queue.' } },
    integrations: { url: '/docs/integrations', data: { title: 'Integrations' } },
  } as Record<string, { url: string; data: { title: string; description?: string } }>,
}))

vi.mock('@/lib/blog/posts', () => ({
  getBlogPosts: () => posts,
  getBlogPost: (slug: string) => posts.find((p) => p.slugs[0] === slug),
}))
vi.mock('@/lib/docs/source', () => ({
  docsSource: { getPage: (slugs: string[]) => docsPages[slugs.join('/')] },
}))

const { getDocsForPost, getPostsForDocsPage } = await import('@/lib/blog/crosslinks')

describe('getDocsForPost', () => {
  it('returns the named docs pages in frontmatter order, with title and description', () => {
    expect(getDocsForPost('newest')).toEqual([
      { url: '/docs/integrations/slack', title: 'Slack', description: 'Connect Slack.' },
      { url: '/docs/product/tickets', title: 'Tickets', description: 'The ticket queue.' },
    ])
  })

  it('resolves a section index page from its folder path', () => {
    expect(getDocsForPost('oldest')).toEqual([{ url: '/docs/integrations', title: 'Integrations', description: undefined }])
  })

  it('skips a docs page that no longer exists instead of rendering a dead link', () => {
    expect(getDocsForPost('middle').map((d) => d.url)).toEqual(['/docs/product/tickets'])
  })

  it('returns nothing for an unknown post', () => {
    expect(getDocsForPost('missing')).toEqual([])
  })
})

describe('getPostsForDocsPage', () => {
  it('lists every post that names the page, newest first', () => {
    expect(getPostsForDocsPage('/docs/product/tickets').all.map((p) => p.url)).toEqual(['/blog/newest', '/blog/middle'])
  })

  it('marks as primary only the posts that name the page first', () => {
    expect(getPostsForDocsPage('/docs/product/tickets').primary).toEqual([
      { url: '/blog/middle', title: 'Middle', subtitle: 'M' },
    ])
    expect(getPostsForDocsPage('/docs/integrations/slack').primary.map((p) => p.url)).toEqual(['/blog/newest'])
  })

  it('returns empty lists for a page no post names', () => {
    expect(getPostsForDocsPage('/docs/product/team')).toEqual({ primary: [], all: [] })
  })
})

// The real content: every post must name at least one docs page, and every
// page it names must exist, or the "Set it up" box and the docs page's
// "From the blog" list silently drop the link.
describe('blog post docs frontmatter', () => {
  const BLOG = path.join(process.cwd(), 'content/blog')
  const DOCS = path.join(process.cwd(), 'content/docs')
  const files = fs.readdirSync(BLOG).filter((f) => f.endsWith('.mdx'))

  // The `docs:` block is a plain YAML list of paths, one per line.
  function frontmatter(file: string): { docs?: string[] } {
    const text = fs.readFileSync(path.join(BLOG, file), 'utf8')
    const match = text.match(/^---\n([\s\S]*?)\n---/)
    if (!match) throw new Error(`${file} has no frontmatter`)
    const list = match[1].match(/^docs:\n((?:[ \t]+- .*\n?)+)/m)
    if (!list) return {}
    return { docs: list[1].trim().split('\n').map((line) => line.replace(/^\s*-\s*/, '').trim()) }
  }

  function docsPageExists(url: string): boolean {
    const rel = url.replace(/^\/docs\/?/, '')
    const base = path.join(DOCS, rel)
    return fs.existsSync(`${base}.mdx`) || fs.existsSync(path.join(base, 'index.mdx'))
  }

  it('finds the posts', () => {
    expect(files.length).toBeGreaterThan(0)
  })

  it.each(files)('%s names docs pages that exist', (file) => {
    const { docs } = frontmatter(file)
    expect(docs, `${file} needs a docs: list`).toBeDefined()
    expect(docs!.length).toBeGreaterThan(0)
    expect(new Set(docs).size, `${file} repeats a docs page`).toBe(docs!.length)
    for (const url of docs!) expect(docsPageExists(url), `${file} → ${url}`).toBe(true)
  })
})
