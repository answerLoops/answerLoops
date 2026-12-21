import { describe, it, expect } from 'vitest'
import fs from 'fs'
import path from 'path'

// User-facing error messages named the upstream vendor and told hosted
// customers to edit a .env file they don't have access to. Both are generic.
//
// Source-file structural assertions — same convention as
// tenant-isolation.test.ts (this project's convention for infra logic that
// isn't easily unit-tested against a live third-party API).

const ROOT = process.cwd()

function read(relPath: string): string {
  const absPath = path.join(ROOT, relPath)
  expect(fs.existsSync(absPath), `File not found: ${relPath}`).toBe(true)
  return fs.readFileSync(absPath, 'utf-8')
}

describe('user-facing import errors do not name the upstream vendor', () => {
  it('rate-limit message is generic', () => {
    const src = read('lib/actions/ingest-url.ts')
    expect(src).not.toContain('Firecrawl rate limit')
    expect(src).toContain('Import rate limit exceeded')
  })

  it('missing-API-key message does not tell hosted customers to edit a .env file', () => {
    const src = read('lib/actions/ingest-url.ts')
    expect(src).not.toContain('FIRECRAWL_API_KEY is not configured. Add it to your .env file.')
    expect(src).toContain('URL import is not configured for this workspace. Contact your administrator.')
  })

  it('decides the busy-service message from the error status, not its text', () => {
    const src = read('lib/actions/ingest-url.ts')
    expect(src).toContain('isScrapeRateLimit(err)')
    expect(src).not.toContain("msg.includes('Rate limit exceeded')")
    expect(src).not.toContain("msg.includes('FirecrawlSdkError')")
  })
})
