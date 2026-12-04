// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

// The Daily email schedule in Settings, General: owners and admins pick the
// hour, time zone and days the daily email goes out. Members see the same
// values read-only. The time zone list always comes from the server.

const h = vi.hoisted(() => ({
  getDigestScheduleAction: vi.fn(),
  updateDigestScheduleAction: vi.fn(),
  setMemberDigestApprovedAction: vi.fn(),
  setMyDigestOptOutAction: vi.fn(),
}))

vi.mock('@/lib/actions/digest', () => h)

import { DigestScheduleSection } from '@/components/settings/digest-schedule'

const ZONES = ['America/Chicago', 'America/New_York', 'Europe/Berlin', 'UTC']

function loaded(canManage: boolean, timeZones = ZONES) {
  return {
    schedule: { timeZone: 'America/New_York', hour: 9, days: 'every_day' as const },
    canManage,
    timeZones,
    me: { userId: 1, role: canManage ? 'owner' : 'member', digestApproved: false, digestOptedOut: false },
  }
}

const hourSelect = () => screen.getByLabelText('Send at') as HTMLSelectElement
const zoneSelect = () => screen.getByLabelText('Time zone') as HTMLSelectElement
const everyDay = () => screen.getByLabelText('Every day') as HTMLInputElement
const weekdays = () => screen.getByLabelText('Weekdays') as HTMLInputElement

beforeEach(() => {
  vi.clearAllMocks()
})

describe('daily email schedule', () => {
  it('shows the title, the helper and the saved values', async () => {
    h.getDigestScheduleAction.mockResolvedValue(loaded(true))
    render(<DigestScheduleSection />)
    await waitFor(() => expect(hourSelect().value).toBe('9'))
    expect(screen.getByText('Daily email')).toBeInTheDocument()
    expect(
      screen.getByText("One email a day with what needs attention. Sent only when there's something in it."),
    ).toBeInTheDocument()
    expect(zoneSelect().value).toBe('America/New_York')
    expect(everyDay().checked).toBe(true)
    expect(weekdays().checked).toBe(false)
    const hours = Array.from(hourSelect().options)
    expect(hours).toHaveLength(24)
    expect(hours[0]).toHaveTextContent('00:00')
    expect(hours[0].value).toBe('0')
    expect(hours[23]).toHaveTextContent('23:00')
    expect(hours[23].value).toBe('23')
  })

  it('offers exactly the time zones the server sent', async () => {
    h.getDigestScheduleAction.mockResolvedValue(loaded(true, ['America/New_York', 'Asia/Tokyo']))
    render(<DigestScheduleSection />)
    await waitFor(() => expect(zoneSelect().value).toBe('America/New_York'))
    expect(Array.from(zoneSelect().options).map((o) => o.value)).toEqual(['America/New_York', 'Asia/Tokyo'])
  })

  it('saves the chosen hour, zone and days and says Saved', async () => {
    h.getDigestScheduleAction.mockResolvedValue(loaded(true))
    h.updateDigestScheduleAction.mockResolvedValue({ ok: true })
    const user = userEvent.setup()
    render(<DigestScheduleSection />)
    await waitFor(() => expect(hourSelect().value).toBe('9'))

    await user.selectOptions(hourSelect(), '7')
    await user.selectOptions(zoneSelect(), 'America/Chicago')
    await user.click(weekdays())
    await user.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Saved'))
    expect(h.updateDigestScheduleAction).toHaveBeenCalledTimes(1)
    const sent = h.updateDigestScheduleAction.mock.calls[0][1] as FormData
    expect(sent.get('hour')).toBe('7')
    expect(sent.get('timeZone')).toBe('America/Chicago')
    expect(sent.get('days')).toBe('weekdays')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('keeps showing the chosen values after a successful save', async () => {
    h.getDigestScheduleAction.mockResolvedValue(loaded(true))
    h.updateDigestScheduleAction.mockResolvedValue({ ok: true })
    const user = userEvent.setup()
    render(<DigestScheduleSection />)
    await waitFor(() => expect(hourSelect().value).toBe('9'))

    await user.selectOptions(hourSelect(), '18')
    await user.selectOptions(zoneSelect(), 'Europe/Berlin')
    await user.click(weekdays())
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Saved'))

    expect(hourSelect().value).toBe('18')
    expect(hourSelect().selectedOptions[0]).toHaveTextContent('18:00')
    expect(zoneSelect().value).toBe('Europe/Berlin')
    expect(zoneSelect().selectedOptions[0]).toHaveTextContent('Europe/Berlin')
    expect(weekdays().checked).toBe(true)
    expect(everyDay().checked).toBe(false)
  })

  it('shows the error the action returns', async () => {
    h.getDigestScheduleAction.mockResolvedValue(loaded(true))
    h.updateDigestScheduleAction.mockResolvedValue({ ok: false, error: 'Pick a time zone from the list.' })
    const user = userEvent.setup()
    render(<DigestScheduleSection />)
    await waitFor(() => expect(hourSelect().value).toBe('9'))
    await user.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Pick a time zone from the list.'))
    expect(screen.queryByText('Saved')).toBeNull()
  })

  it('shows a clear message when the save cannot reach the server', async () => {
    h.getDigestScheduleAction.mockResolvedValue(loaded(true))
    h.updateDigestScheduleAction.mockRejectedValue(new Error('network'))
    const user = userEvent.setup()
    render(<DigestScheduleSection />)
    await waitFor(() => expect(hourSelect().value).toBe('9'))
    await user.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(
        'We could not save the daily email settings. Check your connection and try again.',
      ),
    )
  })

  it('is read-only for members, with no Save button', async () => {
    h.getDigestScheduleAction.mockResolvedValue(loaded(false))
    render(<DigestScheduleSection />)
    await waitFor(() => expect(hourSelect().value).toBe('9'))
    expect(hourSelect()).toBeDisabled()
    expect(zoneSelect()).toBeDisabled()
    expect(everyDay()).toBeDisabled()
    expect(weekdays()).toBeDisabled()
    expect(zoneSelect().value).toBe('America/New_York')
    expect(everyDay().checked).toBe(true)
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()
    expect(screen.getByText('Only owners and admins can change this.')).toBeInTheDocument()
  })

  it('says so when the settings cannot be loaded', async () => {
    h.getDigestScheduleAction.mockResolvedValue(null)
    render(<DigestScheduleSection />)
    await waitFor(() =>
      expect(
        screen.getByText('We could not load the daily email settings. Refresh the page to try again.'),
      ).toBeInTheDocument(),
    )
    expect(screen.queryByLabelText('Send at')).toBeNull()
  })
})
