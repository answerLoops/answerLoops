import { SdkError } from '@mendable/firecrawl-js'
import { logger } from '@/lib/logger'

const MOD = 'ingest/scrape-errors'

export interface ScrapeErrorIds {
  orgId: number
  siteId?: number
  seq?: number
  stage: 'map' | 'scrape' | 'crawl' | 'batch' | 'status' | 'collect'
}

/** Raised when a single-page scrape succeeds but returns no content. */
export class ScrapeEmptyError extends Error {
  constructor() {
    super('Scrape returned no content')
    this.name = 'ScrapeEmptyError'
  }
}

/** Logs only the error's name, status and code alongside the given ids. */
export function logScrapeError(err: unknown, ids: ScrapeErrorIds): void {
  if (err instanceof SdkError) {
    logger.warn('scrape request failed', {
      module: MOD,
      name: err.name,
      status: err.status,
      code: err.code,
      ...ids,
    })
    return
  }
  logger.warn('scrape request failed', {
    module: MOD,
    name: err instanceof Error ? err.name : typeof err,
    ...ids,
  })
}

export function isScrapeRateLimit(err: unknown): boolean {
  return err instanceof SdkError && err.status === 429
}

/**
 * The scraping service did not answer, or answered that it is overloaded or
 * failing. Trying again later can work; a rejected request (4xx) will not.
 */
export function isScrapeTemporarilyUnavailable(err: unknown): boolean {
  if (!(err instanceof SdkError)) return false
  return err.status === undefined || err.status === 429 || err.status >= 500
}
