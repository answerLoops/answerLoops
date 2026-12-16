import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { DEMO_VIDEOS, demoVideosByName, durationSeconds, videoSitemapEntry } from '@/lib/marketing/media'

/**
 * A film embedded on a docs page or blog post reaches crawlers through the
 * page's frontmatter (`videos` on docs, `video` on posts): that list drives
 * the VideoObject JSON-LD and the sitemap's video entries. The <DemoVideo>
 * tag is what readers see. These check the two always name the same films,
 * so a film added to a page is never left out of its metadata, and metadata
 * never advertises a film the page does not show.
 */

const ROOT = path.resolve(__dirname, '../..')

function mdxFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name)
    if (statSync(full).isDirectory()) return mdxFiles(full)
    return name.endsWith('.mdx') ? [full] : []
  })
}

function split(file: string) {
  const text = readFileSync(file, 'utf8')
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text)
  if (!match) throw new Error(`No frontmatter in ${file}`)
  return { frontmatter: match[1], body: match[2] }
}

const embedded = (body: string) => [...body.matchAll(/<DemoVideo\s+demo="([^"]+)"/g)].map((m) => m[1])

function listedVideos(frontmatter: string): string[] {
  const block = /^videos:\n((?:\s+- .+\n?)+)/m.exec(frontmatter)
  return block ? [...block[1].matchAll(/- (\S+)/g)].map((m) => m[1]) : []
}

describe('docs pages list every film they embed', () => {
  const pages = mdxFiles(path.join(ROOT, 'content/docs'))

  it.each(pages.map((file) => [path.relative(ROOT, file), file]))('%s', (_, file) => {
    const { frontmatter, body } = split(file)
    expect(listedVideos(frontmatter)).toEqual(embedded(body))
  })

  it('shows the knowledge base film on the introduction and the knowledge base guide', () => {
    for (const page of ['content/docs/introduction.mdx', 'content/docs/product/knowledge-base.mdx']) {
      const { frontmatter, body } = split(path.join(ROOT, page))
      expect(embedded(body)).toContain('one-knowledge-base')
      expect(listedVideos(frontmatter)).toContain('one-knowledge-base')
    }
  })
})

describe('blog posts name the film they embed', () => {
  const posts = mdxFiles(path.join(ROOT, 'content/blog'))

  it.each(posts.map((file) => [path.relative(ROOT, file), file]))('%s', (_, file) => {
    const { frontmatter, body } = split(file)
    const named = /^video:\s*(\S+)/m.exec(frontmatter)?.[1]
    const films = embedded(body)
    // A post's VideoObject describes one film; a post showing several would
    // need its frontmatter widened first.
    expect(films.length).toBeLessThanOrEqual(1)
    expect(named ? [named] : []).toEqual(films)
  })
})

describe('film registry', () => {
  it.each(Object.entries(DEMO_VIDEOS))('%s has everything structured data needs', (_, video) => {
    expect(video.src).toMatch(/^https:\/\/media\.answerloops\.com\/video\/[\w-]+\.mp4$/)
    expect(video.poster).toMatch(/^https:\/\/media\.answerloops\.com\/video\/[\w-]+\.png$/)
    expect(video.name).toBeTruthy()
    expect(video.uploadDate).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(() => durationSeconds(video.duration!)).not.toThrow()
  })

  it('looks films up by name and refuses unknown names', () => {
    expect(demoVideosByName(['one-knowledge-base'])).toEqual([DEMO_VIDEOS['one-knowledge-base']])
    expect(demoVideosByName()).toEqual([])
    expect(() => demoVideosByName(['toString'])).toThrow(/Unknown demo video/)
  })
})

describe('durationSeconds', () => {
  it.each([
    ['PT38S', 38],
    ['PT9.5S', 10],
    ['PT1M5S', 65],
    ['PT1H', 3600],
  ])('%s is %i seconds', (iso, seconds) => {
    expect(durationSeconds(iso)).toBe(seconds)
  })

  it.each(['PT', '38S', 'P1D', 'PT-5S', ''])('rejects %j', (iso) => {
    expect(() => durationSeconds(iso)).toThrow()
  })
})

describe('videoSitemapEntry', () => {
  it('maps a film to the sitemap video fields', () => {
    const film = DEMO_VIDEOS['one-knowledge-base']
    expect(videoSitemapEntry(film, 'Fallback')).toEqual({
      title: film.name,
      description: film.description,
      thumbnail_loc: film.poster,
      content_loc: film.src,
      duration: durationSeconds(film.duration!),
      publication_date: film.uploadDate,
      family_friendly: 'yes',
    })
  })
})
