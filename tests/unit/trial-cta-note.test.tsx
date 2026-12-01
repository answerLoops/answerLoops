// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { TrialCta } from '@/components/marketing/layout'
import { TRIAL_CTA_NOTE } from '@/lib/marketing/plan-summary'

describe('TrialCta trial note', () => {
  it('shows the trial note under the button by default', () => {
    render(<TrialCta />)
    expect(screen.getByText(TRIAL_CTA_NOTE)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /start your free trial/i })).toBeInTheDocument()
  })

  it('leaves the note out when the page already shows it, keeping the button and pricing link', () => {
    render(<TrialCta showTrialNote={false} />)
    expect(screen.queryByText(TRIAL_CTA_NOTE)).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: /start your free trial/i })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /view plans and model costs/i })).toBeInTheDocument()
  })
})
