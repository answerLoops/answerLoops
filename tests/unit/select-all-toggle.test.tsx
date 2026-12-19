// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { SelectAllToggle } from '@/components/ui/select-all-toggle'

// The row above a checkbox list: how many items are picked, and one button
// that selects every listed item, or clears them once all are selected.

function renderToggle(selectedCount: number, total: number) {
  const onSelectAll = vi.fn()
  const onClearAll = vi.fn()
  render(
    <SelectAllToggle
      selectedCount={selectedCount}
      total={total}
      onSelectAll={onSelectAll}
      onClearAll={onClearAll}
      noun="channels"
    />,
  )
  return { onSelectAll, onClearAll }
}

describe('SelectAllToggle', () => {
  it('renders nothing for an empty list', () => {
    const { container } = render(
      <SelectAllToggle selectedCount={0} total={0} onSelectAll={vi.fn()} onClearAll={vi.fn()} />,
    )
    expect(container).toBeEmptyDOMElement()
  })

  it('offers Select all when nothing is selected', () => {
    renderToggle(0, 3)
    expect(screen.getByText('0 of 3 selected')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Select all channels' })).toHaveTextContent('Select all')
  })

  it('still offers Select all for a partial selection, and clicking it calls onSelectAll only', async () => {
    const user = userEvent.setup()
    const { onSelectAll, onClearAll } = renderToggle(2, 3)

    expect(screen.getByText('2 of 3 selected')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Clear all channels' })).toBeNull()

    await user.click(screen.getByRole('button', { name: 'Select all channels' }))
    expect(onSelectAll).toHaveBeenCalledTimes(1)
    expect(onClearAll).not.toHaveBeenCalled()
  })

  it('switches to Clear all for a full selection, and clicking it calls onClearAll only', async () => {
    const user = userEvent.setup()
    const { onSelectAll, onClearAll } = renderToggle(3, 3)

    expect(screen.getByText('3 of 3 selected')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Select all channels' })).toBeNull()

    const button = screen.getByRole('button', { name: 'Clear all channels' })
    expect(button).toHaveTextContent('Clear all')
    await user.click(button)
    expect(onClearAll).toHaveBeenCalledTimes(1)
    expect(onSelectAll).not.toHaveBeenCalled()
  })

  it('changes the aria-label as the selection crosses into "all selected" and back', () => {
    const props = { total: 2, onSelectAll: vi.fn(), onClearAll: vi.fn(), noun: 'channels' }
    const { rerender } = render(<SelectAllToggle {...props} selectedCount={1} />)
    expect(screen.getByRole('button')).toHaveAttribute('aria-label', 'Select all channels')

    rerender(<SelectAllToggle {...props} selectedCount={2} />)
    expect(screen.getByRole('button')).toHaveAttribute('aria-label', 'Clear all channels')

    rerender(<SelectAllToggle {...props} selectedCount={0} />)
    expect(screen.getByRole('button')).toHaveAttribute('aria-label', 'Select all channels')
  })

  it('names the items generically when no noun is given', () => {
    render(<SelectAllToggle selectedCount={0} total={1} onSelectAll={vi.fn()} onClearAll={vi.fn()} />)
    expect(screen.getByRole('button', { name: 'Select all items' })).toBeInTheDocument()
  })

  it('is a plain button, so it never submits a surrounding form', () => {
    renderToggle(0, 1)
    expect(screen.getByRole('button')).toHaveAttribute('type', 'button')
  })
})
