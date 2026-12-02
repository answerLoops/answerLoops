// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

// The Workspace name field in Settings, General (#818): it shows the current
// name, lets owners and admins rename the workspace, refreshes the dashboard so
// the top bar follows, and is read-only for members.

const h = vi.hoisted(() => ({
  getWorkspaceNameAction: vi.fn(),
  updateWorkspaceNameAction: vi.fn(),
  refresh: vi.fn(),
}))

vi.mock('@/lib/actions/workspace', () => ({ getWorkspaceNameAction: h.getWorkspaceNameAction }))
vi.mock('@/lib/actions/onboarding', () => ({ updateWorkspaceNameAction: h.updateWorkspaceNameAction }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: h.refresh }) }))

import { WorkspaceNameSection } from '@/components/settings/workspace-name'

beforeEach(() => {
  vi.clearAllMocks()
})

const field = () => screen.getByLabelText('Workspace name') as HTMLInputElement
const save = () => screen.getByRole('button', { name: 'Save name' })

describe('workspace name field', () => {
  it('shows the current name, capped at 48 characters', async () => {
    h.getWorkspaceNameAction.mockResolvedValue({ name: 'Acme Support', canManage: true })
    render(<WorkspaceNameSection />)
    await waitFor(() => expect(field().value).toBe('Acme Support'))
    expect(field().maxLength).toBe(48)
    expect(field().readOnly).toBe(false)
  })

  it('keeps Save off until the name changes, and off again when it is changed back', async () => {
    h.getWorkspaceNameAction.mockResolvedValue({ name: 'Acme Support', canManage: true })
    const user = userEvent.setup()
    render(<WorkspaceNameSection />)
    await waitFor(() => expect(field().value).toBe('Acme Support'))
    expect(save()).toBeDisabled()
    await user.type(field(), '!')
    expect(save()).toBeEnabled()
    await user.type(field(), '{Backspace}')
    expect(save()).toBeDisabled()
    // Spaces alone at either end are not a change.
    await user.type(field(), '  ')
    expect(save()).toBeDisabled()
    // Nor can the name be emptied.
    await user.clear(field())
    expect(save()).toBeDisabled()
    await user.type(field(), '   ')
    expect(save()).toBeDisabled()
  })

  it('saves the new name, confirms it and refreshes the dashboard', async () => {
    h.getWorkspaceNameAction.mockResolvedValue({ name: 'Acme Support', canManage: true })
    h.updateWorkspaceNameAction.mockResolvedValue(null)
    const user = userEvent.setup()
    render(<WorkspaceNameSection />)
    await waitFor(() => expect(field().value).toBe('Acme Support'))
    await user.clear(field())
    await user.type(field(), 'Northwind Help Desk')
    await user.click(save())

    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Saved. The top bar now shows the new name.'))
    const sent = h.updateWorkspaceNameAction.mock.calls[0][1] as FormData
    expect(sent.get('name')).toBe('Northwind Help Desk')
    expect(h.refresh).toHaveBeenCalledTimes(1)
    // The saved name is the new baseline, so Save turns off again.
    expect(save()).toBeDisabled()
  })

  it('shows the server message and keeps the typed name when a save is refused', async () => {
    h.getWorkspaceNameAction.mockResolvedValue({ name: 'Acme Support', canManage: true })
    h.updateWorkspaceNameAction.mockResolvedValue({ error: 'Type a name for your workspace.' })
    const user = userEvent.setup()
    render(<WorkspaceNameSection />)
    await waitFor(() => expect(field().value).toBe('Acme Support'))
    await user.clear(field())
    await user.type(field(), 'X')
    await user.click(save())

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Type a name for your workspace.'))
    expect(field().value).toBe('X')
    expect(h.refresh).not.toHaveBeenCalled()
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('shows a clear message when the save cannot reach the server', async () => {
    h.getWorkspaceNameAction.mockResolvedValue({ name: 'Acme Support', canManage: true })
    h.updateWorkspaceNameAction.mockRejectedValue(new Error('network'))
    const user = userEvent.setup()
    render(<WorkspaceNameSection />)
    await waitFor(() => expect(field().value).toBe('Acme Support'))
    await user.type(field(), ' Team')
    await user.click(save())
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent('We could not save the name. Check your connection and try again.')
    )
    expect(h.refresh).not.toHaveBeenCalled()
  })

  it('is read-only for members, with no Save button', async () => {
    h.getWorkspaceNameAction.mockResolvedValue({ name: 'Acme Support', canManage: false })
    render(<WorkspaceNameSection />)
    await waitFor(() => expect(field().value).toBe('Acme Support'))
    expect(field().readOnly).toBe(true)
    expect(screen.queryByRole('button', { name: 'Save name' })).toBeNull()
    expect(screen.getByText('Only owners and admins can change this.')).toBeInTheDocument()
  })

  it('says so when the name cannot be loaded', async () => {
    h.getWorkspaceNameAction.mockResolvedValue(null)
    render(<WorkspaceNameSection />)
    await waitFor(() => expect(screen.getByText('We could not load the workspace name. Refresh the page to try again.')).toBeInTheDocument())
    expect(screen.queryByLabelText('Workspace name')).toBeNull()
  })
})
