// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

// The Daily email schedule in Settings, General: the send time is fixed and
// shown as text; owners and admins pick the days. Members see the same choice
// read-only.

const h = vi.hoisted(() => ({
  getDigestScheduleAction: vi.fn(),
  updateDigestScheduleAction: vi.fn(),
  setMemberDigestApprovedAction: vi.fn(),
  setMyDigestOptOutAction: vi.fn(),
}))

vi.mock('@/lib/actions/digest', () => h)

import { DigestScheduleSection } from '@/components/settings/digest-schedule'

function loaded(canManage: boolean, days: 'every_day' | 'weekdays' = 'every_day') {
  return {
    schedule: { days },
    canManage,
    me: { userId: 1, role: canManage ? 'owner' : 'member', digestApproved: false, digestOptedOut: false },
  }
}

const everyDay = () => screen.getByLabelText('Every day') as HTMLInputElement
const weekdays = () => screen.getByLabelText('Weekdays') as HTMLInputElement

beforeEach(() => {
  vi.clearAllMocks()
})

describe('daily email schedule', () => {
  it('shows the title, the helper, the fixed send time and the saved days', async () => {
    h.getDigestScheduleAction.mockResolvedValue(loaded(true))
    render(<DigestScheduleSection />)
    await waitFor(() => expect(everyDay().checked).toBe(true))
    expect(screen.getByText('Daily email')).toBeInTheDocument()
    expect(
      screen.getByText("One email a day with what needs attention. Sent only when there's something in it."),
    ).toBeInTheDocument()
    expect(screen.getByText('Sent at 8:45 AM Eastern.')).toBeInTheDocument()
    expect(weekdays().checked).toBe(false)
    expect(screen.getByRole('group', { name: 'Days' })).toBeInTheDocument()
  })

  it('offers no time or time zone picker', async () => {
    h.getDigestScheduleAction.mockResolvedValue(loaded(true))
    render(<DigestScheduleSection />)
    await waitFor(() => expect(everyDay().checked).toBe(true))
    expect(screen.queryByLabelText('Send at')).toBeNull()
    expect(screen.queryByLabelText('Time zone')).toBeNull()
    expect(screen.queryByRole('combobox')).toBeNull()
  })

  it('shows weekdays when that is what was saved', async () => {
    h.getDigestScheduleAction.mockResolvedValue(loaded(true, 'weekdays'))
    render(<DigestScheduleSection />)
    await waitFor(() => expect(weekdays().checked).toBe(true))
    expect(everyDay().checked).toBe(false)
  })

  it('saves only the chosen days and says Saved', async () => {
    h.getDigestScheduleAction.mockResolvedValue(loaded(true))
    h.updateDigestScheduleAction.mockResolvedValue({ ok: true })
    const user = userEvent.setup()
    render(<DigestScheduleSection />)
    await waitFor(() => expect(everyDay().checked).toBe(true))

    await user.click(weekdays())
    await user.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Saved'))
    expect(h.updateDigestScheduleAction).toHaveBeenCalledTimes(1)
    const sent = h.updateDigestScheduleAction.mock.calls[0][1] as FormData
    expect([...sent.keys()]).toEqual(['days'])
    expect(sent.get('days')).toBe('weekdays')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('keeps showing the chosen days after a successful save', async () => {
    h.getDigestScheduleAction.mockResolvedValue(loaded(true))
    h.updateDigestScheduleAction.mockResolvedValue({ ok: true })
    const user = userEvent.setup()
    render(<DigestScheduleSection />)
    await waitFor(() => expect(everyDay().checked).toBe(true))

    await user.click(weekdays())
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Saved'))

    expect(weekdays().checked).toBe(true)
    expect(everyDay().checked).toBe(false)
  })

  it('hides Saved once the choice changes again', async () => {
    h.getDigestScheduleAction.mockResolvedValue(loaded(true))
    h.updateDigestScheduleAction.mockResolvedValue({ ok: true })
    const user = userEvent.setup()
    render(<DigestScheduleSection />)
    await waitFor(() => expect(everyDay().checked).toBe(true))

    await user.click(weekdays())
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Saved'))

    await user.click(everyDay())
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('shows the error the action returns', async () => {
    h.getDigestScheduleAction.mockResolvedValue(loaded(true))
    h.updateDigestScheduleAction.mockResolvedValue({ ok: false, error: 'Pick Every day or Weekdays.' })
    const user = userEvent.setup()
    render(<DigestScheduleSection />)
    await waitFor(() => expect(everyDay().checked).toBe(true))
    await user.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Pick Every day or Weekdays.'))
    expect(screen.queryByText('Saved')).toBeNull()
  })

  it('shows a clear message when the save cannot reach the server', async () => {
    h.getDigestScheduleAction.mockResolvedValue(loaded(true))
    h.updateDigestScheduleAction.mockRejectedValue(new Error('network'))
    const user = userEvent.setup()
    render(<DigestScheduleSection />)
    await waitFor(() => expect(everyDay().checked).toBe(true))
    await user.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(
        'We could not save the daily email settings. Check your connection and try again.',
      ),
    )
  })

  it('is read-only for members, with no Save button, and still shows the send time', async () => {
    h.getDigestScheduleAction.mockResolvedValue(loaded(false))
    render(<DigestScheduleSection />)
    await waitFor(() => expect(everyDay().checked).toBe(true))
    expect(everyDay()).toBeDisabled()
    expect(weekdays()).toBeDisabled()
    expect(screen.getByText('Sent at 8:45 AM Eastern.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()
    expect(screen.getByText('Only owners and admins can change this.')).toBeInTheDocument()
  })

  it('shows Loading until the settings arrive', async () => {
    let resolve!: (v: unknown) => void
    h.getDigestScheduleAction.mockReturnValue(new Promise((r) => (resolve = r)))
    render(<DigestScheduleSection />)
    expect(screen.getByText('Loading…')).toBeInTheDocument()
    expect(screen.queryByLabelText('Every day')).toBeNull()

    resolve(loaded(true))
    await waitFor(() => expect(everyDay().checked).toBe(true))
    expect(screen.queryByText('Loading…')).toBeNull()
  })

  it('shows Saving and disables the button while the save is in flight, then Saved', async () => {
    h.getDigestScheduleAction.mockResolvedValue(loaded(true))
    let resolve!: (v: unknown) => void
    h.updateDigestScheduleAction.mockReturnValue(new Promise((r) => (resolve = r)))
    const user = userEvent.setup()
    render(<DigestScheduleSection />)
    await waitFor(() => expect(everyDay().checked).toBe(true))

    await user.click(screen.getByRole('button', { name: 'Save' }))

    const saving = await screen.findByRole('button', { name: 'Saving…' })
    expect(saving).toBeDisabled()
    expect(screen.queryByRole('status')).toBeNull()

    resolve({ ok: true })
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Saved'))
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled()
  })

  it('clears an earlier error when the next save succeeds', async () => {
    h.getDigestScheduleAction.mockResolvedValue(loaded(true))
    h.updateDigestScheduleAction
      .mockResolvedValueOnce({ ok: false, error: 'Pick Every day or Weekdays.' })
      .mockResolvedValueOnce({ ok: true })
    const user = userEvent.setup()
    render(<DigestScheduleSection />)
    await waitFor(() => expect(everyDay().checked).toBe(true))

    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument())

    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Saved'))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('hides an error once the choice changes again', async () => {
    h.getDigestScheduleAction.mockResolvedValue(loaded(true))
    h.updateDigestScheduleAction.mockResolvedValue({ ok: false, error: 'Pick Every day or Weekdays.' })
    const user = userEvent.setup()
    render(<DigestScheduleSection />)
    await waitFor(() => expect(everyDay().checked).toBe(true))

    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument())

    await user.click(weekdays())
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('says so when loading the settings fails outright', async () => {
    h.getDigestScheduleAction.mockRejectedValue(new Error('network'))
    render(<DigestScheduleSection />)
    await waitFor(() =>
      expect(
        screen.getByText('We could not load the daily email settings. Refresh the page to try again.'),
      ).toBeInTheDocument(),
    )
  })

  it('says so when the settings cannot be loaded', async () => {
    h.getDigestScheduleAction.mockResolvedValue(null)
    render(<DigestScheduleSection />)
    await waitFor(() =>
      expect(
        screen.getByText('We could not load the daily email settings. Refresh the page to try again.'),
      ).toBeInTheDocument(),
    )
    expect(screen.queryByLabelText('Every day')).toBeNull()
  })
})
