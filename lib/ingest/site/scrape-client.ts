import { Firecrawl, type CrawlOptions, type ScrapeOptions } from '@mendable/firecrawl-js'

/** The one place that builds the scraping client, so every caller reads the same settings. */
export function scrapeClient(): Firecrawl {
  const apiKey = process.env.FIRECRAWL_API_KEY
  if (!apiKey) throw new Error('FIRECRAWL_API_KEY is not set')
  const apiUrl = process.env.FIRECRAWL_API_URL // optional: point to a self-hosted instance
  return new Firecrawl({ apiKey, ...(apiUrl ? { apiUrl } : {}) })
}

/**
 * How every site page is read: main content as markdown, no page chrome, no
 * embedded images, public network only. Request headers, scripted actions and
 * location overrides are never set.
 */
export const SCRAPE_OPTIONS = {
  formats: ['markdown'],
  onlyMainContent: true,
  excludeTags: ['nav', 'header', 'footer', 'aside'],
  timeout: 30_000,
  proxy: 'basic',
  parsers: [],
  removeBase64Images: true,
  blockAds: true,
  skipTlsVerification: false,
} as const satisfies ScrapeOptions

/** Crawl settings that keep a crawl on the site's own host and respect its robots rules. */
export const CRAWL_OPTIONS_BASE = {
  allowExternalLinks: false,
  allowSubdomains: false,
  crawlEntireDomain: false,
  maxDiscoveryDepth: 10,
  sitemap: 'include',
  ignoreQueryParameters: true,
  scrapeOptions: SCRAPE_OPTIONS,
} as const satisfies CrawlOptions
