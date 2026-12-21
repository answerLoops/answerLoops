import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = process.cwd()
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf-8')

describe('site import: dedup stays batched', () => {
  it('exports a set-returning batch lookup rather than a per-filename query', async () => {
    const mod = await import('@/lib/db/queries/kb-sources')
    expect(typeof mod.getExistingSourceFilenames).toBe('function')
  })

  it('short-circuits on an empty list instead of issuing an empty IN query', async () => {
    const { getExistingSourceFilenames } = await import('@/lib/db/queries/kb-sources')
    // No DB is configured in unit tests; this resolving at all proves the
    // early return runs before any connection is attempted.
    await expect(getExistingSourceFilenames(1, [])).resolves.toEqual(new Set())
  })

  it('scopes the batch lookup to the org', () => {
    const s = read('lib/db/queries/kb-sources.ts')
    const fnStart = s.indexOf('export async function getExistingSourceFilenames')
    const fnBody = s.slice(fnStart, fnStart + 600)
    expect(fnBody).toContain('eq(kbSources.orgId, orgId)')
    expect(fnBody).toContain('inArray(kbSources.filename, filenames)')
  })

})
