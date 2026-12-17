import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const source = readFileSync(join(process.cwd(), 'lib/actions/kb-retitle.ts'), 'utf8')

describe('kb-retitle call budget', () => {
  it('declares its own fixed call budget', () => {
    expect(source).toMatch(/const CALLS_PER_WINDOW = 200\b/)
  })

  it('does not import from the shared KB limits module', () => {
    expect(source).not.toMatch(/from\s+['"]@\/lib\/kb\/limits['"]/)
  })
})
