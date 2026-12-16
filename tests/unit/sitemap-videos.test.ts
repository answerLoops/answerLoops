import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

// The real Fumadocs source drags .mdx through vite, which vitest cannot parse,
// so the pages come from a stub that mirrors the frontmatter shape.
vi.mock('@/lib/docs/source', () => ({
  docsSource: {
    getPages: () => [
      { url: '/docs/introduction', data: { title: 'What is answerLoops?', videos: ['three-am-docs', 'one-knowledge-base'] } },
      { url: '/docs/product/knowledge-base', data: { title: 'Knowledge Base', videos: ['one-knowledge-base'] } },
      { url: '/docs/integrations/slack', data: { title: 'Slack' } },
    ],
  },
}))
vi.mock('@/lib/blog/posts', () => ({
  getBlogPosts: () => [
    { url: '/blog/with-film', data: { title: 'With a film', datePublished: '2026-01-01', video: 'three-am' } },
    { url: '/blog/without-film', data: { title: 'Without a film', datePublished: '2026-01-01' } },
  ],
}))

import sitemap from '@/app/sitemap'
import { DEMO_VIDEOS } from '@/lib/marketing/media'

/**
 * Pages that show a film carry it in the sitemap, so search engines can
 * surface the film as a video result without first rendering the page.
 */

const original = process.env.DEPLOYMENT_MODE
beforeEach(() => {
  process.env.DEPLOYMENT_MODE = 'cloud'
})
afterAll(() => {
  process.env.DEPLOYMENT_MODE = original
})

const entry = (path: string) => sitemap().find((item) => item.url === `https://answerloops.com${path}`)

describe('sitemap video entries', () => {
  it('lists every film a docs page embeds, in page order', () => {
    expect(entry('/docs/introduction')!.videos!.map((video) => video.content_loc)).toEqual([
      DEMO_VIDEOS['three-am-docs'].src,
      DEMO_VIDEOS['one-knowledge-base'].src,
    ])
  })

  it('describes the knowledge base film for the knowledge base guide', () => {
    const [video] = entry('/docs/product/knowledge-base')!.videos!
    expect(video).toMatchObject({
      title: 'One knowledge base for every channel',
      thumbnail_loc: 'https://media.answerloops.com/video/one-knowledge-base-poster.png',
      content_loc: 'https://media.answerloops.com/video/one-knowledge-base.mp4',
      publication_date: '2026-12-16',
    })
    expect(video.duration).toBeGreaterThan(0)
  })

  it('lists a blog post film', () => {
    expect(entry('/blog/with-film')!.videos!.map((video) => video.content_loc)).toEqual([DEMO_VIDEOS['three-am'].src])
  })

  it('leaves the field off pages without a film', () => {
    expect(entry('/docs/integrations/slack')).not.toHaveProperty('videos')
    expect(entry('/blog/without-film')).not.toHaveProperty('videos')
  })
})
