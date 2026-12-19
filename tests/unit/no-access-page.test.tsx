// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import NoAccessPage from '@/app/(dashboard)/no-access/page'

// The page a workspace link lands on when the person is not a member of that
// workspace (app/(dashboard)/no-access/page.tsx).

afterEach(() => cleanup())

describe('NoAccessPage', () => {
  it('says the person has no access to the workspace', () => {
    render(<NoAccessPage />)
    expect(screen.getByRole('heading', { name: "You don't have access to this workspace." })).toBeTruthy()
  })

  it('links to the dashboard', () => {
    render(<NoAccessPage />)
    const link = screen.getByRole('link', { name: 'Go to your dashboard' })
    expect(link.getAttribute('href')).toBe('/dashboard')
  })

  it('has no other links', () => {
    render(<NoAccessPage />)
    expect(screen.getAllByRole('link')).toHaveLength(1)
  })
})
