// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { OverageHistory } from '@/components/billing/overage-history'

afterEach(() => cleanup())

describe('OverageHistory', () => {
  it('history lists months with links', () => {
    render(
      <OverageHistory
        history={[
          { period: '2026-12', amountCents: 6500, status: 'invoiced', invoiceUrl: 'https://invoice.test/12' },
          { period: '2026-11', amountCents: 500, status: 'paid', invoiceUrl: 'https://invoice.test/11' },
          { period: '2026-10', amountCents: 1000, status: 'payment_failed', invoiceUrl: null },
          { period: '2026-09', amountCents: 1500, status: 'pending', invoiceUrl: null },
        ]}
      />
    )
    expect(screen.getByText('December 2026')).toBeTruthy()
    expect(screen.getByText('$65')).toBeTruthy()
    expect(screen.getByText('Paid')).toBeTruthy()
    expect(screen.getByText('Payment failed')).toBeTruthy()
    expect(screen.getByText('Invoice sent')).toBeTruthy()
    expect(screen.getByText('Being invoiced')).toBeTruthy()
    const links = screen.getAllByRole('link', { name: /View invoice/ })
    expect(links.map((a) => a.getAttribute('href'))).toEqual(['https://invoice.test/12', 'https://invoice.test/11'])
    for (const a of links) {
      expect(a.getAttribute('target')).toBe('_blank')
      expect(a.getAttribute('rel')).toContain('noopener')
    }
  })

  it('renders nothing with no charges', () => {
    const { container } = render(<OverageHistory history={[]} />)
    expect(container.innerHTML).toBe('')
  })
})

describe('OverageHistory statuses and amounts', () => {
  it('labels a voided charge and shows cents', () => {
    render(
      <OverageHistory
        history={[
          { period: '2026-08', amountCents: 1275, status: 'void', invoiceUrl: null },
          { period: '2026-07', amountCents: 123456, status: 'paid', invoiceUrl: null },
        ]}
      />
    )
    expect(screen.getByText('Voided')).toBeTruthy()
    expect(screen.getByText('$12.75')).toBeTruthy()
    expect(screen.getByText('$1,234.56')).toBeTruthy()
    expect(screen.getByText('August 2026')).toBeTruthy()
    expect(screen.queryByRole('link', { name: /View invoice/ })).toBeNull()
  })
})

describe('OverageHistory money format', () => {
  it('shows two decimals when an amount has cents, and none when it is whole dollars', () => {
    render(
      <OverageHistory
        history={[
          { period: '2026-12', amountCents: 1250, status: 'paid', invoiceUrl: null },
          { period: '2026-11', amountCents: 1500, status: 'paid', invoiceUrl: null },
        ]}
      />
    )
    expect(screen.getByText('$12.50')).toBeTruthy()
    expect(screen.getByText('$15')).toBeTruthy()
  })
})
