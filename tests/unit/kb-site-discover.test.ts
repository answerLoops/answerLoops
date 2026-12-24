import { describe, it, expect, vi } from 'vitest'

vi.mock('@/lib/db/drizzle', () => ({ getDb: vi.fn() }))

import { selectSiteUrls } from '@/lib/ingest/site/discover'
import { CRAWL_OPTIONS_BASE, SCRAPE_OPTIONS } from '@/lib/ingest/site/scrape-client'

const site = { host: 'docs.example.com', pathPrefix: '/docs' }
const on = (paths: string[]) => paths.map((p) => `https://docs.example.com${p}`)
const select = (urls: string[], target = site) => selectSiteUrls(urls, target, { resolveDns: false })

describe('choosing the pages of a site', () => {
  it('keeps only pages under the entered address and path, in canonical order', async () => {
    const result = await select([
      ...on(['/docs/b', '/docs/a', '/docsearch', '/other']),
      'https://evil.example.org/docs/x',
      'https://docs.example.com.evil.com/docs/x',
    ])
    expect(result.urls).toEqual(on(['/docs/a', '/docs/b']))
    expect(result.inScope).toBe(2)
  })

  it('leaves out sections that hold comments, lists and listings, and file downloads', async () => {
    const result = await select(on(['/docs/guide', '/docs/forum/topic', '/docs/blog/page/3', '/docs/manual.pdf', '/docs/archive.zip']))
    expect(result.urls).toEqual(on(['/docs/guide']))
  })

  it('does not leave out the section the user typed as the address', async () => {
    const result = await select(on(['/community/rules', '/community/forum/x']), { host: 'docs.example.com', pathPrefix: '/community' })
    expect(result.urls).toEqual(on(['/community/rules']))
  })

  it('drops translated and older copies only when the page they copy is present', async () => {
    const result = await select(on(['/docs/x', '/docs/fr/x', '/docs/v1/x', '/docs/v2/y']))
    expect(result.urls).toEqual(on(['/docs/v2/y', '/docs/x']))
  })

  it('drops a URL longer than the limit among thousands of others', async () => {
    const many = Array.from({ length: 4_999 }, (_, i) => `https://docs.example.com/docs/p${i}`)
    const long = `https://docs.example.com/docs/${'a'.repeat(3_000)}`
    const result = await select([...many, long])
    expect(result.urls).toHaveLength(4_999)
  })

  it('keeps a root import to the site host and strips fragments and tracking addresses to canonical form', async () => {
    const result = await select(['https://Docs.Example.com/ai/overview#top', 'https://docs.example.com/go/x'], { host: 'docs.example.com', pathPrefix: '/' })
    expect(result.urls).toEqual(['https://docs.example.com/ai/overview', 'https://docs.example.com/go/x'])
  })

  it('resolves each host once, however many pages are on it', async () => {
    const resolver = vi.fn(async () => [{ address: '93.184.216.34', family: 4 as const }])
    const urls = Array.from({ length: 5_000 }, (_, i) => `https://docs.example.com/docs/p${i}`)
    const { filterImportableUrls } = await import('@/lib/ingest/url-validation')
    await filterImportableUrls(urls, { resolver })
    expect(resolver).toHaveBeenCalledTimes(1)
  })
})

describe('how pages are read', () => {
  it('pins the read options', () => {
    expect(SCRAPE_OPTIONS).toEqual({
      formats: ['markdown'],
      onlyMainContent: true,
      excludeTags: ['nav', 'header', 'footer', 'aside'],
      timeout: 30_000,
      proxy: 'basic',
      parsers: [],
      removeBase64Images: true,
      blockAds: true,
      skipTlsVerification: false,
    })
    for (const key of ['headers', 'actions', 'location']) expect(SCRAPE_OPTIONS).not.toHaveProperty(key)
  })

  it('keeps a crawl on the site host and respects its robots rules', () => {
    expect(CRAWL_OPTIONS_BASE).toMatchObject({
      allowExternalLinks: false,
      allowSubdomains: false,
      crawlEntireDomain: false,
      ignoreQueryParameters: true,
    })
    expect(CRAWL_OPTIONS_BASE).not.toHaveProperty('ignoreRobotsTxt')
  })
})
