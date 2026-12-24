// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { PROVIDER_HOSTS, isAllowedRedirect, redirectToProvider } from '@/lib/url/provider-redirect'

describe('isAllowedRedirect', () => {
  it('accepts https addresses on a listed host', () => {
    expect(isAllowedRedirect('https://github.com/apps/x/installations/new?state=s', PROVIDER_HOSTS.github)).toBe(true)
    expect(isAllowedRedirect('https://slack.com/oauth/v2/authorize?client_id=1', PROVIDER_HOSTS.slack)).toBe(true)
    expect(isAllowedRedirect('https://discord.com/oauth2/authorize?client_id=1', PROVIDER_HOSTS.discord)).toBe(true)
  })

  it('accepts any https address when no hosts are given', () => {
    expect(isAllowedRedirect('https://checkout.example.com/c/pay/1')).toBe(true)
  })

  it.each([
    ['another host', 'https://example.com/apps/x'],
    ['a lookalike subdomain', 'https://github.com.example.com/x'],
    ['a subdomain of the host', 'https://evil.github.com/x'],
    ['plain http', 'http://github.com/x'],
    ['a script address', 'javascript:alert(1)'],
    ['a data address', 'data:text/html,hi'],
    ['credentials in the address', 'https://user:pw@github.com/x'],
    ['a relative path', '/settings'],
    ['an empty string', ''],
  ])('refuses %s', (_label, value) => {
    expect(isAllowedRedirect(value, PROVIDER_HOSTS.github)).toBe(false)
  })

  it('refuses non-strings', () => {
    expect(isAllowedRedirect(undefined)).toBe(false)
    expect(isAllowedRedirect(null)).toBe(false)
    expect(isAllowedRedirect(42)).toBe(false)
  })

  it('refuses non-https addresses even with no host list', () => {
    expect(isAllowedRedirect('http://checkout.example.com/')).toBe(false)
    expect(isAllowedRedirect('javascript:alert(1)')).toBe(false)
  })
})

describe('redirectToProvider', () => {
  afterEach(() => vi.restoreAllMocks())

  it('navigates and returns true for an allowed address', () => {
    const assign = vi.spyOn(window.location, 'assign').mockImplementation(() => {})
    expect(redirectToProvider('https://slack.com/oauth/v2/authorize', PROVIDER_HOSTS.slack)).toBe(true)
    expect(assign).toHaveBeenCalledWith('https://slack.com/oauth/v2/authorize')
  })

  it('stays put and returns false for a refused address', () => {
    const assign = vi.spyOn(window.location, 'assign').mockImplementation(() => {})
    expect(redirectToProvider('https://example.com/', PROVIDER_HOSTS.slack)).toBe(false)
    expect(redirectToProvider('javascript:alert(1)')).toBe(false)
    expect(assign).not.toHaveBeenCalled()
  })
})

describe('callers', () => {
  const ROOT = process.cwd()
  const callers: [string, string | null][] = [
    ['components/billing/use-upgrade.ts', null],
    ['app/(dashboard)/billing/page.tsx', null],
    ['components/settings/github.tsx', 'github'],
    ['components/settings/slack.tsx', 'slack'],
    ['components/settings/discord.tsx', 'discord'],
    ['app/onboarding/wizard.tsx', 'github'],
    ['app/onboarding/wizard.tsx', 'slack'],
  ]

  it.each(callers)('%s sends the browser away only through the checked helper (%s)', (file, provider) => {
    const src = fs.readFileSync(path.join(ROOT, file), 'utf-8')
    expect(src).not.toMatch(/window\.location\.href\s*=/)
    expect(src).not.toMatch(/window\.location\.(assign|replace)\(/)
    expect(src).toMatch(
      provider ? new RegExp(`redirectToProvider\\([^)]*PROVIDER_HOSTS\\.${provider}\\)`) : /redirectToProvider\(url\)/
    )
  })

  it('lists the host each connect route actually builds', () => {
    const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf-8')
    expect(read('app/api/github/install-url/route.ts')).toContain('https://github.com/apps/')
    expect(read('app/api/slack/install/route.ts')).toContain("new URL('https://slack.com/oauth/v2/authorize')")
    expect(read('lib/discord/oauth.ts')).toContain("new URL('https://discord.com/oauth2/authorize')")
  })
})
