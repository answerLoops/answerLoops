import { afterEach, describe, it, expect, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { articleCapForOrg } from '@/lib/kb/limits'
import { getOrgFlagValue } from '@/lib/db/queries/feature-flags'

vi.mock('@/lib/db/queries/feature-flags', () => ({ getOrgFlagValue: vi.fn() }))

afterEach(() => {
  vi.unstubAllEnvs()
  vi.resetAllMocks()
})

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
  it('resolves to 50000 for self-hosted workspaces without looking up a flag', async () => {
    vi.stubEnv('DEPLOYMENT_MODE', 'self-hosted')
    for (const orgId of [1, 42, 999_999]) {
      await expect(articleCapForOrg(orgId)).resolves.toBe(50_000)
    }
    expect(getOrgFlagValue).not.toHaveBeenCalled()
  })

  it('applies an override only to the hosted workspace it belongs to', async () => {
    vi.stubEnv('DEPLOYMENT_MODE', 'cloud')
    vi.mocked(getOrgFlagValue).mockImplementation(async (orgId) => orgId === 42 ? '50000' : undefined)
    await expect(articleCapForOrg(42)).resolves.toBe(50_000)
    await expect(articleCapForOrg(43)).resolves.toBe(10_000)
    expect(getOrgFlagValue).toHaveBeenCalledWith(42, 'kb_article_limit')
  })

  it.each(['0', '-1', '50001', '10000.5', '5e4', '50000\n'])('uses the hosted default for an invalid override %j', async (flag) => {
    vi.stubEnv('DEPLOYMENT_MODE', 'cloud')
    vi.mocked(getOrgFlagValue).mockResolvedValue(flag)
    await expect(articleCapForOrg(42)).resolves.toBe(10_000)
  })

  it('can lower a hosted workspace limit', async () => {
    vi.stubEnv('DEPLOYMENT_MODE', 'cloud')
    vi.mocked(getOrgFlagValue).mockResolvedValue('5000')
    await expect(articleCapForOrg(42)).resolves.toBe(5_000)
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
