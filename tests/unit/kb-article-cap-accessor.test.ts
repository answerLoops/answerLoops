import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { articleCapForOrg } from '@/lib/kb/limits'

function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.next') continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...sourceFiles(full))
    else if (/\.(ts|tsx|mjs|js)$/.test(entry.name)) out.push(full)
  }
  return out
}

describe('articleCapForOrg', () => {
  it('resolves to 50000 for any org id', async () => {
    for (const orgId of [1, 42, 999_999]) {
      await expect(articleCapForOrg(orgId)).resolves.toBe(50_000)
    }
  })

  it('is the only reader of the cap constant in app, lib, bot and components', () => {
    const root = process.cwd()
    const limits = path.join(root, 'lib/kb/limits.ts')
    const offenders: string[] = []
    for (const dir of ['app', 'lib', 'bot', 'components']) {
      const abs = path.join(root, dir)
      if (!fs.existsSync(abs)) continue
      for (const file of sourceFiles(abs)) {
        if (file === limits) continue
        if (fs.readFileSync(file, 'utf8').includes('MAX_ARTICLES_PER_ORG')) offenders.push(path.relative(root, file))
      }
    }
    expect(offenders).toEqual([])
  })
})
