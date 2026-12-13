import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

// What Pro overage billing exposes publicly.
//
// 1. Session exemption. Only the bot's month-close route skips the session
//    proxy (it checks BOT_SECRET itself). The owner's budget settings and the
//    billing status must keep needing a signed-in session. Checked with the
//    same matching rule auth.ts uses, so a broad prefix such as
//    '/api/billing' or '/api/billing/overage' added later is caught too.
// 2. Cloud-internal settings. The trial's automated-reply allowance and the
//    staff address for its warnings are managed-service operations settings.
//    They are read from the environment, but they are not part of the
//    documented self-host configuration and must not be published.

const ROOT = process.cwd()
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf-8')

const authSrc = read('auth.ts')
const publicPaths = (() => {
  const match = authSrc.match(/const PUBLIC_PATHS = \[([\s\S]*?)\]/)
  if (!match) throw new Error('Could not find PUBLIC_PATHS in auth.ts')
  return match[1].split(',').map((s) => s.trim().replace(/^'|'$/g, '')).filter(Boolean)
})()
// Mirrors isPublicPath in auth.ts.
const isPublic = (pathname: string) => publicPaths.some((p) => pathname === p || pathname.startsWith(`${p}/`))

describe('overage routes and the session proxy', () => {
  it('auth.ts still matches public paths by exact path or path prefix', () => {
    expect(authSrc).toContain('PUBLIC_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`))')
  })

  it('lets the bot reach the month-close route without a session', () => {
    expect(fs.existsSync(path.join(ROOT, 'app/api/billing/overage/run/route.ts'))).toBe(true)
    expect(isPublic('/api/billing/overage/run')).toBe(true)
  })

  it.each([
    '/api/billing/overage-settings',
    '/api/billing/status',
    '/api/billing/overage',
    '/api/billing',
  ])('keeps %s behind a signed-in session', (route) => {
    expect(isPublic(route), `${route} must not be exempt from the session check`).toBe(false)
  })

  it('the settings route authorises through the session, never the bot secret', () => {
    // Owner-only behaviour is exercised in overage-settings-route.test.ts.
    const src = read('app/api/billing/overage-settings/route.ts')
    expect(src).not.toContain('isPlatformBotRequest(')
    expect(src).toContain("requireOrgAccess(['owner'])")
  })
})

const INTERNAL_VARS = ['TRIAL_AI_REPLY_LIMIT', 'TRIAL_LIMIT_ALERT_EMAIL']
const TEXT_EXT = new Set(['.md', '.mdx', '.txt', '.json', '.html', '.xml', '.yml', '.yaml'])

function walk(dir: string): string[] {
  const abs = path.join(ROOT, dir)
  if (!fs.existsSync(abs)) return []
  return fs.readdirSync(abs, { withFileTypes: true }).flatMap((e) => {
    const rel = path.join(dir, e.name)
    if (e.isDirectory()) return walk(rel)
    return TEXT_EXT.has(path.extname(e.name)) ? [rel] : []
  })
}

const publicFiles = [
  ...walk('content'),
  ...walk('public'),
  ...['README.md', 'CONTRIBUTING.md', 'ARCHITECTURE.md', 'SECURITY.md', 'TESTING-GUIDE.md', '.env.example'].filter((f) =>
    fs.existsSync(path.join(ROOT, f)),
  ),
]

describe('cloud-internal trial settings stay out of public docs', () => {
  it('scans the docs site, public files and top-level readmes', () => {
    expect(publicFiles).toContain('public/llms.txt')
    expect(publicFiles).toContain('README.md')
    expect(publicFiles).toContain(path.join('content', 'docs', 'reference', 'environment-variables.mdx'))
    expect(publicFiles.filter((f) => f.startsWith(`content${path.sep}docs`)).length).toBeGreaterThan(20)
  })

  it.each(INTERNAL_VARS)('%s is not named on any public surface', (name) => {
    const leaks = publicFiles.filter((f) => read(f).includes(name))
    expect(leaks, `${name} appears in public files`).toEqual([])
  })

  it('the code that reads them is still where this guard expects', () => {
    // If either variable is renamed, this guard must follow it.
    expect(read('lib/billing/overage.ts')).toContain('process.env.TRIAL_AI_REPLY_LIMIT')
    expect(read('lib/email/send.ts')).toContain('process.env.TRIAL_LIMIT_ALERT_EMAIL')
  })

  it('the overage price variable, which self-hosters may set, is documented', () => {
    expect(read('content/docs/reference/environment-variables.mdx')).toContain('`STRIPE_PRICE_PRO_OVERAGE`')
  })
})
