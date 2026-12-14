// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { TrialCta } from '@/components/docs/trial-cta'
import { START_HREF } from '@/components/marketing/nav-shared'
import { TRIAL_CTA_NOTE } from '@/lib/marketing/plan-summary'

/**
 * The trial panel on docs pages. Its button must reach the same trial entry
 * point as the docs header, and its note must come from the plan table so a
 * change to the trial length or price shows up without editing MDX.
 */
describe('docs TrialCta', () => {
  it('links to the trial entry point and shows the current trial note', () => {
    render(<TrialCta title="Go live in under 10 minutes" />)
    const panel = screen.getByRole('complementary', { name: 'Go live in under 10 minutes' })
    const button = screen.getByRole('link', { name: /Start your free trial/ })
    expect(panel.contains(button)).toBe(true)
    expect(button.getAttribute('href')).toBe(START_HREF)
    expect(screen.getByText(TRIAL_CTA_NOTE)).toBeTruthy()
  })

  it('shows the supporting line only when one is given', () => {
    const { container, rerender } = render(<TrialCta title="Try it" />)
    expect(container.querySelectorAll('aside > div:first-child > *')).toHaveLength(1)
    rerender(<TrialCta title="Try it">Connect a channel first.</TrialCta>)
    expect(screen.getByText('Connect a channel first.')).toBeTruthy()
    expect(container.querySelectorAll('aside > div:first-child > *')).toHaveLength(2)
  })

  it('falls back to a default title', () => {
    render(<TrialCta />)
    expect(screen.getByRole('complementary', { name: 'Start your free trial' })).toBeTruthy()
  })
})
