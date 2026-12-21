import { describe, it, expect } from 'vitest'
import fs from 'fs'
import path from 'path'

// Reported bug: importing a site that yields 0 pages (e.g. an unreachable
// domain, a waitlist/login gate, or robots.txt blocking the crawler) showed
// "Imported 0 articles from 0 pages." in green — the same success color as a
// real import. The color logic only branched on `incomplete`, never on
// whether anything was actually created. Same bug existed in the single-file
// upload status message. Source-shape assertions against the internal
// (non-exported) FileUploadSection/UrlIngestSection functions in
// app/(dashboard)/kb/page.tsx — matches this repo's convention for
// UI-logic-in-page-component cases (see tests/unit/billing-limit-warning.test.ts).

const ROOT = process.cwd()

function readSrc(relPath: string): string {
  const absPath = path.join(ROOT, relPath)
  expect(fs.existsSync(absPath), `File not found: ${relPath}`).toBe(true)
  return fs.readFileSync(absPath, 'utf-8')
}

const src = () => readSrc('app/(dashboard)/kb/page.tsx')

describe('FileUploadSection — status color reflects whether any chunks were extracted', () => {
  it('is red when created is 0', () => {
    const s = src()
    const idx = s.indexOf("result.created === 0 ? 'text-red-600' : 'text-green-600'")
    expect(idx).toBeGreaterThan(-1)
  })

  it('shows a diagnostic message instead of "Ingested 0 chunks" when nothing was extracted', () => {
    const s = src()
    expect(s).toMatch(/No chunks extracted from \$\{result\.filename\}/)
  })
})
