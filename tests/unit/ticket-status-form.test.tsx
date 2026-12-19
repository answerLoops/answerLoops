// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

vi.mock('@/lib/actions/tickets', () => ({ updateTicketStatusAction: vi.fn() }))

import { updateTicketStatusAction } from '@/lib/actions/tickets'
import { TicketStatusForm } from '@/components/tickets/ticket-status-form'

describe('TicketStatusForm', () => {
  it('asks only for the status and optional notes, not a name', () => {
    const { container } = render(<TicketStatusForm ticketId={4} currentStatus="open" />)
    expect(screen.getByLabelText('Status')).toHaveValue('open')
    expect(screen.getByLabelText('Resolution notes (optional)')).toBeInTheDocument()
    expect(screen.queryByLabelText('Your name')).toBeNull()
    expect(container.querySelector('input[name="staffName"]')).toBeNull()
    expect(container.querySelector('input[name="ticketId"]')).toHaveValue('4')
  })

  it('keeps the saved status selected and clears notes after submitting an update', async () => {
    vi.mocked(updateTicketStatusAction).mockResolvedValueOnce(null)

    const { rerender } = render(<TicketStatusForm ticketId={4} currentStatus="open" />)
    const select = screen.getByLabelText('Status')
    const notes = screen.getByLabelText('Resolution notes (optional)')

    fireEvent.change(select, { target: { value: 'resolved' } })
    fireEvent.change(notes, { target: { value: 'Fixed in latest release' } })
    fireEvent.click(screen.getByRole('button', { name: 'Update status' }))

    await waitFor(() => expect(updateTicketStatusAction).toHaveBeenCalledTimes(1))

    rerender(<TicketStatusForm ticketId={4} currentStatus="resolved" />)

    expect(screen.getByLabelText('Status')).toHaveValue('resolved')
    expect(screen.getByLabelText('Resolution notes (optional)')).toHaveValue('')
  })
})
