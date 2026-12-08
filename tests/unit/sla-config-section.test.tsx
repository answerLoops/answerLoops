// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import type { SLAConfig } from '@/types'

// SLA Configuration in Settings, General. Each priority row is its own form,
// and its two hour fields carry their own labels, so they still read
// correctly on a phone where the column headers are hidden.

vi.mock('@/lib/actions/sla', () => ({ updateSLAAction: vi.fn(async () => null) }))
vi.mock('@/lib/actions/roi', () => ({ saveROIConfigAction: vi.fn(async () => null) }))
vi.mock('@/components/settings/workspace-name', () => ({ WorkspaceNameSection: () => null }))
vi.mock('@/components/settings/digest-schedule', () => ({ DigestScheduleSection: () => null }))

import { GeneralSection } from '@/components/settings/general'

const configs: SLAConfig[] = [
  { id: 1, priority: 'critical', response_hours: 1, resolve_hours: 4, updated_at: '' },
  { id: 2, priority: 'high', response_hours: 4, resolve_hours: 24, updated_at: '' },
  { id: 3, priority: 'medium', response_hours: 8, resolve_hours: 48, updated_at: '' },
  { id: 4, priority: 'low', response_hours: 24, resolve_hours: 96, updated_at: '' },
]

describe('SLA Configuration', () => {
  it('labels every hour field, with each row its own form holding its saved values', () => {
    const { container } = render(<GeneralSection slaConfigs={configs} />)

    const response = screen.getAllByLabelText('Response (hours)') as HTMLInputElement[]
    const resolve = screen.getAllByLabelText('Resolve (hours)') as HTMLInputElement[]
    expect(response.map((i) => i.value)).toEqual(['1', '4', '8', '24'])
    expect(resolve.map((i) => i.value)).toEqual(['4', '24', '48', '96'])
    expect(response.map((i) => i.name)).toEqual(Array(4).fill('responseHours'))
    expect(resolve.map((i) => i.name)).toEqual(Array(4).fill('resolveHours'))

    const forms = Array.from(container.querySelectorAll('form'))
    expect(forms).toHaveLength(4)
    forms.forEach((form, i) => {
      const hidden = form.querySelector('input[name="priority"]') as HTMLInputElement
      expect(hidden.value).toBe(configs[i].priority)
      expect(form).toContainElement(response[i])
      expect(form).toContainElement(resolve[i])
      expect(within(form).getByRole('button', { name: 'Save' })).toBeInTheDocument()
    })
  })

  it('keeps the column headers out of the accessibility tree, since each field has its own label', () => {
    render(<GeneralSection slaConfigs={configs} />)
    const header = screen.getByText('Priority').parentElement as HTMLElement
    expect(header).toHaveAttribute('aria-hidden', 'true')
  })

  it('shows a loading line before the priorities arrive', () => {
    render(<GeneralSection slaConfigs={null} />)
    expect(screen.getByText('Loading…')).toBeInTheDocument()
    expect(screen.queryByLabelText('Response (hours)')).not.toBeInTheDocument()
  })
})
