// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import { PricingComparisonTable } from '@/components/marketing/pricing-comparison-table'
import { rateLimitPerMinute } from '@/lib/billing/entitlements'

afterEach(cleanup)

function rowCells(feature: string) {
  const row = screen.getByRole('rowheader', { name: feature }).closest('tr') as HTMLElement
  return within(row).getAllByRole('cell')
}

describe('PricingComparisonTable cell rendering', () => {
  it('renders one cell per plan for every feature row, under Standard, Pro and Enterprise columns', () => {
    render(<PricingComparisonTable />)
    expect(within(screen.getAllByRole('rowgroup')[0]).getAllByRole('columnheader').map((h) => h.textContent)).toEqual([
      'Feature',
      'Standard',
      'Pro',
      'Enterprise',
    ])
    for (const row of screen.getAllByRole('row').filter((r) => within(r).queryAllByRole('cell').length)) {
      expect(within(row).getAllByRole('cell')).toHaveLength(3)
    }
  })

  it('announces boolean cells as Included / Not included for each plan', () => {
    render(<PricingComparisonTable />)
    // Pro-and-up feature: absent on Standard, present on Pro and Enterprise.
    const pro = rowCells('Priority support').map((c) => c.textContent)
    expect(pro).toEqual(['—Not included', 'Included', 'Included'])
    // Enterprise-only feature.
    const ent = rowCells('Custom invoicing').map((c) => c.textContent)
    expect(ent).toEqual(['—Not included', '—Not included', 'Included'])
  })

  it('renders string cells verbatim instead of an included marker', () => {
    render(<PricingComparisonTable />)
    const replies = rowCells('Estimated AI replies / month')
    expect(replies.map((c) => c.textContent)).toEqual(['500', '3,000', 'Unlimited'])
    for (const cell of replies) expect(within(cell).queryByText(/included/i)).toBeNull()
  })

  it('derives the API rate-limit row from the entitlement limits', () => {
    render(<PricingComparisonTable />)
    expect(rowCells('MCP / Agent API rate limit').map((c) => c.textContent)).toEqual([
      `${rateLimitPerMinute('standard')} req/min`,
      `${rateLimitPerMinute('pro')} req/min`,
      `${rateLimitPerMinute('enterprise')} req/min`,
    ])
  })

  it('lists plan-wide features above the table rather than as rows', () => {
    render(<PricingComparisonTable />)
    const list = screen.getByRole('heading', { name: 'In every plan' }).parentElement as HTMLElement
    expect(within(list).getByText('CSV export')).toBeTruthy()
    expect(screen.queryByRole('rowheader', { name: 'CSV export' })).toBeNull()
  })
})
