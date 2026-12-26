import { describe, it, expect } from 'vitest'
import fs from 'fs'
import path from 'path'

// The wizard awaits this action directly and handles its result before
// navigating. A server-side redirect would bypass that handoff.
const ROOT = process.cwd()

function read(relPath: string): string {
  const absPath = path.join(ROOT, relPath)
  expect(fs.existsSync(absPath), `File not found: ${relPath}`).toBe(true)
  return fs.readFileSync(absPath, 'utf-8')
}

describe('completeOnboardingAction no longer throws via redirect()', () => {
  it('does not import or call redirect from next/navigation', () => {
    const src = read('lib/actions/onboarding.ts')
    expect(src).not.toContain("import { redirect } from 'next/navigation'")
    expect(src).not.toContain("redirect('/dashboard')")
    expect(src).not.toContain("redirect('/login')")
  })

  it('returns a plain result the caller can branch on', () => {
    const src = read('lib/actions/onboarding.ts')
    expect(src).toContain('export async function completeOnboardingAction(): Promise<{ error?: string } | null>')
    expect(src).toContain('requireOrgAccess')
    expect(src).toContain('return { error: access.error }')
    expect(src).toContain('return null')
  })
})
