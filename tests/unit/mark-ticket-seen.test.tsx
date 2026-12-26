// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

const { seen, returnToQueue, replace } = vi.hoisted(() => ({
  seen: vi.fn(), returnToQueue: vi.fn(), replace: vi.fn(),
}))
vi.mock('@/lib/actions/notifications', () => ({ markTicketSeenAction: seen, returnTicketToNewRepliesAction: returnToQueue }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace }) }))

import { MarkTicketSeen } from '@/components/notifications/mark-ticket-seen'

beforeEach(() => {
  vi.resetAllMocks()
  seen.mockResolvedValue({ ok: true })
})
afterEach(cleanup)

describe('MarkTicketSeen', () => {
  it('renders nothing and marks the ticket seen on mount', () => {
    const { container } = render(<MarkTicketSeen ticketNumber={12} />)
    expect(container).toBeEmptyDOMElement()
    expect(seen).toHaveBeenCalledTimes(1)
    expect(seen).toHaveBeenCalledWith(12)
  })

  it('does not call again on a re-render with the same ticket', () => {
    const { rerender } = render(<MarkTicketSeen ticketNumber={12} />)
    rerender(<MarkTicketSeen ticketNumber={12} />)
    expect(seen).toHaveBeenCalledTimes(1)
  })

  it('waits for the read update before returning the ticket to the queue', async () => {
    let finishOpening!: (result: { ok: boolean }) => void
    seen.mockReturnValueOnce(new Promise((resolve) => { finishOpening = resolve }))
    returnToQueue.mockResolvedValue({ ok: true })
    render(<MarkTicketSeen ticketNumber={12} hasCustomerReply />)

    await userEvent.click(screen.getByRole('button', { name: 'Return to New replies' }))
    expect(returnToQueue).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Returning…' })).toBeDisabled()
    finishOpening({ ok: true })
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/tickets?newActivity=1&sort=activity'))
    expect(returnToQueue).toHaveBeenCalledWith(12)
  })

  it('keeps the user on the ticket if it cannot be returned', async () => {
    returnToQueue.mockResolvedValue({ ok: false })
    render(<MarkTicketSeen ticketNumber={12} hasCustomerReply />)
    await userEvent.click(screen.getByRole('button', { name: 'Return to New replies' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Try again')
    expect(replace).not.toHaveBeenCalled()
  })

  it('calls again when the ticket number changes', () => {
    const { rerender } = render(<MarkTicketSeen ticketNumber={12} />)
    rerender(<MarkTicketSeen ticketNumber={13} />)
    expect(seen).toHaveBeenCalledTimes(2)
    expect(seen).toHaveBeenLastCalledWith(13)
  })
})
