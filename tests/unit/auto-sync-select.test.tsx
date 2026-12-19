// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { AutoSyncSelect } from '@/components/kb/auto-sync-select'

const m = vi.hoisted(() => ({ action: vi.fn(async (): Promise<{ error?: string } | null> => null) }))
vi.mock('@/lib/actions/kb-auto-sync', () => ({ setAutoSyncIntervalAction: m.action }))

const DAY = 24 * 60 * 60 * 1000

beforeEach(() => {
  vi.clearAllMocks()
  m.action.mockResolvedValue(null)
})

describe('AutoSyncSelect', () => {
  it('offers Off, 5, 10 and 30 days, shows the saved choice, and notes hourly commit checks for repos', () => {
    render(<AutoSyncSelect kind="github_repo" repoId={4} value={10} lastSynced={null} />)
    const select = screen.getByRole('combobox', { name: /auto-sync/i }) as HTMLSelectElement
    expect([...select.options].map((o) => o.textContent)).toEqual(['Off', 'Every 5 days', 'Every 10 days', 'Every 30 days'])
    expect(select.value).toBe('10')
    expect(screen.getByText(/also checks hourly for new commits/i)).toBeTruthy()
  })

  it('shows Off, and no next-sync date, when automatic sync is off', () => {
    render(<AutoSyncSelect kind="notion" value={null} lastSynced={new Date().toISOString()} />)
    expect((screen.getByRole('combobox') as HTMLSelectElement).value).toBe('off')
    expect(screen.queryByText(/next sync/i)).toBeNull()
  })

  it('shows when the next sync is due: the last sync plus the interval', () => {
    const last = new Date(Date.now() - 2 * DAY)
    render(<AutoSyncSelect kind="notion" value={5} lastSynced={last.toISOString()} />)
    expect(screen.getByText(`Next sync: ${new Date(last.getTime() + 5 * DAY).toLocaleDateString()}`)).toBeTruthy()
  })

  it('says it is due within the hour when the interval has already passed or it never synced', () => {
    const { unmount } = render(<AutoSyncSelect kind="notion" value={5} lastSynced={new Date(Date.now() - 20 * DAY).toISOString()} />)
    expect(screen.getByText(/within the hour/i)).toBeTruthy()
    unmount()
    render(<AutoSyncSelect kind="notion" value={5} lastSynced={null} />)
    expect(screen.getByText(/within the hour/i)).toBeTruthy()
  })

  it('saves a repo choice as soon as it changes, naming the repo', async () => {
    const user = userEvent.setup()
    render(<AutoSyncSelect kind="github_repo" repoId={4} value={null} lastSynced={null} />)
    await user.selectOptions(screen.getByRole('combobox'), '30')
    await waitFor(() => expect(m.action).toHaveBeenCalledTimes(1))
    const sent = (m.action.mock.calls[0] as unknown as [unknown, FormData])[1]
    expect(Object.fromEntries(sent)).toEqual({ kind: 'github_repo', repoId: '4', days: '30' })
    expect((screen.getByRole('combobox') as HTMLSelectElement).value).toBe('30')
  })

  it('saves turning it off, and a notion choice without a repo id', async () => {
    const user = userEvent.setup()
    render(<AutoSyncSelect kind="notion" value={5} lastSynced={null} />)
    await user.selectOptions(screen.getByRole('combobox'), 'off')
    await waitFor(() => expect(m.action).toHaveBeenCalled())
    const sent = (m.action.mock.calls[0] as unknown as [unknown, FormData])[1]
    expect(Object.fromEntries(sent)).toEqual({ kind: 'notion', days: 'off' })
  })

  it('puts the old choice back and shows the reason when the save is refused', async () => {
    m.action.mockResolvedValue({ error: 'Forbidden' })
    const user = userEvent.setup()
    render(<AutoSyncSelect kind="github_repo" repoId={4} value={5} lastSynced={null} />)
    await user.selectOptions(screen.getByRole('combobox'), '30')
    expect((await screen.findByRole('alert')).textContent).toBe('Forbidden')
    expect((screen.getByRole('combobox') as HTMLSelectElement).value).toBe('5')
  })

  it('follows the saved value when the server sends a new one', () => {
    const { rerender } = render(<AutoSyncSelect kind="notion" value={5} lastSynced={null} />)
    rerender(<AutoSyncSelect kind="notion" value={30} lastSynced={null} />)
    expect((screen.getByRole('combobox') as HTMLSelectElement).value).toBe('30')
  })
})
