// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { OverageBudgetCard } from '@/components/billing/overage-budget-card'
import type { BillingOverage } from '@/lib/billing/overage'

function overage(over: Partial<BillingOverage> = {}): BillingOverage {
  return {
    softCap: true,
    overUnits: 0,
    accruedCents: 0,
    budgetCents: null,
    stopAtBudget: false,
    hasPaymentMethod: true,
    editable: true,
    blockedBy: null,
    history: [],
    ...over,
  }
}

let fetchMock: ReturnType<typeof vi.fn>

beforeEach(() => {
  fetchMock = vi.fn(async () => ({ ok: true, json: async () => ({ budgetCents: 5000, stopAtBudget: true }) }))
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('OverageBudgetCard', () => {
  it('saves budget and stop via PATCH', async () => {
    const onSaved = vi.fn()
    render(<OverageBudgetCard overage={overage()} isAppTrial={false} onSaved={onSaved} />)
    const user = userEvent.setup()
    const toggle = screen.getByRole('switch', { name: 'Stop answering when the budget is reached' })
    // The stop needs a budget first.
    expect(toggle).toBeDisabled()
    await user.type(screen.getByLabelText('Monthly overage budget (USD)'), '50')
    expect(toggle).toBeEnabled()
    await user.click(toggle)
    await user.click(screen.getByRole('button', { name: 'Save budget' }))
    await waitFor(() => expect(onSaved).toHaveBeenCalled())
    expect(fetchMock).toHaveBeenCalledWith('/api/billing/overage-settings', expect.objectContaining({ method: 'PATCH' }))
    const body = JSON.parse((fetchMock.mock.calls[0] as unknown as [string, { body: string }])[1].body)
    expect(body).toEqual({ budgetDollars: 50, stopAtBudget: true })
  })

  it('clearing the budget sends null and turns the stop off', async () => {
    render(<OverageBudgetCard overage={overage({ budgetCents: 5000, stopAtBudget: true })} isAppTrial={false} onSaved={vi.fn()} />)
    const user = userEvent.setup()
    const input = screen.getByLabelText('Monthly overage budget (USD)')
    expect(input).toHaveValue(50)
    await user.clear(input)
    expect(screen.getByRole('switch', { name: 'Stop answering when the budget is reached' })).not.toBeChecked()
    await user.click(screen.getByRole('button', { name: 'Save budget' }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalled())
    const body = JSON.parse((fetchMock.mock.calls[0] as unknown as [string, { body: string }])[1].body)
    expect(body).toEqual({ budgetDollars: null, stopAtBudget: false })
  })

  it('shows the error the server returns and does not report a save', async () => {
    fetchMock.mockResolvedValue({ ok: false, json: async () => ({ error: 'Set a budget before turning on the stop.' }) })
    const onSaved = vi.fn()
    render(<OverageBudgetCard overage={overage({ budgetCents: 5000 })} isAppTrial={false} onSaved={onSaved} />)
    await userEvent.setup().click(screen.getByRole('button', { name: 'Save budget' }))
    expect(await screen.findByText('Set a budget before turning on the stop.')).toBeTruthy()
    expect(onSaved).not.toHaveBeenCalled()
  })

  it('non-owner sees read-only values', () => {
    render(<OverageBudgetCard overage={overage({ editable: false, budgetCents: 5000, stopAtBudget: true })} isAppTrial={false} onSaved={vi.fn()} />)
    expect(screen.queryByLabelText('Monthly overage budget (USD)')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Save budget' })).toBeNull()
    expect(screen.getByText(/\$50 a month/)).toBeTruthy()
    expect(screen.getByText(/Stops answering when reached/)).toBeTruthy()
    expect(screen.getByText(/Only the workspace owner can change the budget/)).toBeTruthy()
  })

  it('trial renders disabled inputs and the trial note', () => {
    render(<OverageBudgetCard overage={null} isAppTrial onSaved={vi.fn()} />)
    expect(screen.getByText('Overage budgets are available once your trial ends.')).toBeTruthy()
    expect(screen.getByLabelText('Monthly overage budget (USD)')).toBeDisabled()
    expect(screen.getByRole('switch', { name: 'Stop answering when the budget is reached' })).toBeDisabled()
    expect(screen.queryByRole('button', { name: 'Save budget' })).toBeNull()
  })

  it('renders nothing on a plan without overage', () => {
    const { container } = render(<OverageBudgetCard overage={null} isAppTrial={false} onSaved={vi.fn()} />)
    expect(container.innerHTML).toBe('')
  })

  it('no-card pro shows add-card note', () => {
    render(<OverageBudgetCard overage={overage({ hasPaymentMethod: false })} isAppTrial={false} onSaved={vi.fn()} />)
    expect(screen.getByText('Add a card to keep answering past 3,000 AI replies a month.')).toBeTruthy()
  })

  it('shows the usage line', () => {
    render(<OverageBudgetCard overage={overage({ overUnits: 1234, accruedCents: 6500 })} isAppTrial={false} onSaved={vi.fn()} />)
    expect(screen.getByText('1,234 over · $65 so far · charged after the month ends')).toBeTruthy()
  })

  it('shows set-a-budget prompt only when over 3,000 without budget', () => {
    const { rerender } = render(<OverageBudgetCard overage={overage({ overUnits: 0 })} isAppTrial={false} onSaved={vi.fn()} />)
    expect(screen.queryByText('Set a budget to control overage spend.')).toBeNull()
    rerender(<OverageBudgetCard overage={overage({ overUnits: 5, accruedCents: 500 })} isAppTrial={false} onSaved={vi.fn()} />)
    expect(screen.getByText('Set a budget to control overage spend.')).toBeTruthy()
    rerender(<OverageBudgetCard overage={overage({ overUnits: 5, accruedCents: 500, budgetCents: 5000 })} isAppTrial={false} onSaved={vi.fn()} />)
    expect(screen.queryByText('Set a budget to control overage spend.')).toBeNull()
  })

  it('says replies are paused when the budget stopped them', () => {
    render(<OverageBudgetCard overage={overage({ blockedBy: 'budget', budgetCents: 0, stopAtBudget: true })} isAppTrial={false} onSaved={vi.fn()} />)
    expect(screen.getByText(/Automated replies are paused/)).toBeTruthy()
  })
})

describe('OverageBudgetCard save states and edge values', () => {
  it('shows Saving… and disables the button while the PATCH is in flight', async () => {
    let resolve!: (v: unknown) => void
    fetchMock.mockImplementation(() => new Promise((r) => { resolve = r }))
    const onSaved = vi.fn()
    render(<OverageBudgetCard overage={overage({ budgetCents: 5000 })} isAppTrial={false} onSaved={onSaved} />)
    await userEvent.setup().click(screen.getByRole('button', { name: 'Save budget' }))
    const busy = await screen.findByRole('button', { name: 'Saving…' })
    expect(busy).toBeDisabled()
    resolve({ ok: true, json: async () => ({}) })
    await waitFor(() => expect(onSaved).toHaveBeenCalled())
    expect(screen.getByRole('button', { name: 'Save budget' })).toBeEnabled()
  })

  it('shows a retry message on a network error and does not report a save', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'))
    const onSaved = vi.fn()
    render(<OverageBudgetCard overage={overage({ budgetCents: 5000 })} isAppTrial={false} onSaved={onSaved} />)
    await userEvent.setup().click(screen.getByRole('button', { name: 'Save budget' }))
    expect(await screen.findByText('Could not save the budget. Please try again.')).toBeTruthy()
    expect(onSaved).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Save budget' })).toBeEnabled()
  })

  it('treats a $0 budget as a budget, so the stop can be turned on', async () => {
    render(<OverageBudgetCard overage={overage({ budgetCents: 0, stopAtBudget: true })} isAppTrial={false} onSaved={vi.fn()} />)
    expect(screen.getByLabelText('Monthly overage budget (USD)')).toHaveValue(0)
    const toggle = screen.getByRole('switch', { name: 'Stop answering when the budget is reached' })
    expect(toggle).toBeEnabled()
    expect(toggle).toBeChecked()
    await userEvent.setup().click(screen.getByRole('button', { name: 'Save budget' }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalled())
    const body = JSON.parse((fetchMock.mock.calls[0] as unknown as [string, { body: string }])[1].body)
    expect(body).toEqual({ budgetDollars: 0, stopAtBudget: true })
  })

  it('non-owner with no budget sees "No budget set" and no stop wording', () => {
    render(<OverageBudgetCard overage={overage({ editable: false, budgetCents: null })} isAppTrial={false} onSaved={vi.fn()} />)
    expect(screen.getByText('No budget set')).toBeTruthy()
    expect(screen.queryByText(/Stops answering when reached|Keeps answering past it/)).toBeNull()
  })

  it('non-owner sees that replies keep going past the budget when the stop is off', () => {
    render(<OverageBudgetCard overage={overage({ editable: false, budgetCents: 2575, stopAtBudget: false })} isAppTrial={false} onSaved={vi.fn()} />)
    expect(screen.getByText('Budget: $25.75 a month · Keeps answering past it')).toBeTruthy()
  })

  it('without a card, the paused note says replies resume when a card is added', () => {
    render(<OverageBudgetCard overage={overage({ blockedBy: 'budget', hasPaymentMethod: false, budgetCents: 0, stopAtBudget: true })} isAppTrial={false} onSaved={vi.fn()} />)
    expect(screen.getByText('Automated replies are paused until next month, or until you add a card.')).toBeTruthy()
    expect(screen.queryByText(/Raise the budget or turn off the stop/)).toBeNull()
  })

  it('with a card, the paused note tells the owner how to resume', () => {
    render(<OverageBudgetCard overage={overage({ blockedBy: 'budget', budgetCents: 0, stopAtBudget: true })} isAppTrial={false} onSaved={vi.fn()} />)
    expect(screen.getByText(/Raise the budget or turn off the stop to resume/)).toBeTruthy()
    expect(screen.queryByText(/until you add a card/)).toBeNull()
  })
})

describe('OverageBudgetCard money format', () => {
  it('shows two decimals for a budget or accrued amount with cents', () => {
    render(<OverageBudgetCard overage={overage({ editable: false, budgetCents: 2550, overUnits: 10, accruedCents: 1250 })} isAppTrial={false} onSaved={vi.fn()} />)
    expect(screen.getByText(/Budget: \$25\.50 a month/)).toBeTruthy()
    expect(screen.getByText('10 over · $12.50 so far · charged after the month ends')).toBeTruthy()
  })
})
