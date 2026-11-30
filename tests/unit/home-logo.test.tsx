// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { cleanup, render, screen } from '@testing-library/react'
import { HomeLogo } from '@/components/home-logo'
import { MARKETING_URL } from '@/lib/site'

afterEach(() => {
  cleanup()
  vi.unstubAllEnvs()
})

describe('HomeLogo', () => {
  it('links to the marketing homepage on the hosted service', () => {
    vi.stubEnv('DEPLOYMENT_MODE', 'cloud')
    render(<HomeLogo>logo</HomeLogo>)
    const link = screen.getByRole('link', { name: 'answerLoops home' })
    expect(link.getAttribute('href')).toBe(MARKETING_URL)
  })

  it('is not a link on a self-hosted install, which has no marketing site', () => {
    vi.stubEnv('DEPLOYMENT_MODE', '')
    render(<HomeLogo>logo</HomeLogo>)
    expect(screen.queryByRole('link')).toBeNull()
    expect(screen.getByText('logo')).toBeTruthy()
  })

  it('keeps the caller’s layout classes either way', () => {
    vi.stubEnv('DEPLOYMENT_MODE', 'cloud')
    const { container } = render(<HomeLogo className="flex gap-2">logo</HomeLogo>)
    expect(container.firstElementChild?.className).toBe('flex gap-2')
  })
})

describe('logos on pages before the dashboard do not link to "/"', () => {
  // On the app host "/" redirects to /dashboard, which sends a signed-out or
  // not-yet-subscribed visitor straight back to the page they were on.
  for (const file of ['app/login/page.tsx', 'app/checkout/page.tsx']) {
    it(`${file} uses HomeLogo`, () => {
      const src = readFileSync(path.join(process.cwd(), file), 'utf-8')
      expect(src).toContain('<HomeLogo')
      expect(src).not.toMatch(/href="\/"/)
      // A tap target at least 44px tall.
      expect(src).toMatch(/<HomeLogo className="[^"]*min-h-11[^"]*"/)
    })
  }

  it('the dashboard sidebar logo goes to the dashboard directly', () => {
    const src = readFileSync(path.join(process.cwd(), 'app/(dashboard)/layout.tsx'), 'utf-8')
    expect(src).not.toMatch(/href="\/"/)
    expect(src).toContain('<Link href="/dashboard" className="flex items-center gap-3 rounded-xl')
  })
})
