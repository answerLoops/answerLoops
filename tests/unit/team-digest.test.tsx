// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

// The "Daily email" control on each row of Settings, Team. Owners and admins
// get the email already and can only turn their own copy off. Members get it
// once an owner or admin approves them, and then can turn their own copy off.

const h = vi.hoisted(() => ({
  setMemberDigestApprovedAction: vi.fn(),
  setMyDigestOptOutAction: vi.fn(),
  getDigestScheduleAction: vi.fn(),
  updateDigestScheduleAction: vi.fn(),
}))

vi.mock('@/lib/actions/digest', () => h)
vi.mock('@/lib/actions/invitations', () => ({
  sendInviteAction: vi.fn(),
  revokeInviteAction: vi.fn(),
  removeMemberAction: vi.fn(),
  transferOwnershipAction: vi.fn(),
}))
vi.mock('@/lib/live-events', () => ({ subscribeLiveEvents: () => () => {} }))

import { TeamSection } from '@/components/settings/team'

type Row = {
  membership_id: number
  user_id: number
  role: string
  joined_at: string
  email: string | null
  name: string | null
  digest_approved: boolean
  digest_opted_out: boolean
}

function row(id: number, name: string, role: string, extra: Partial<Row> = {}): Row {
  return {
    membership_id: id,
    user_id: id,
    role,
    joined_at: '2026-01-01T00:00:00.000Z',
    email: `${name.toLowerCase()}@example.com`,
    name,
    digest_approved: false,
    digest_opted_out: false,
    ...extra,
  }
}

const OWNER = row(1, 'Ada', 'owner')
const ADMIN = row(2, 'Grace', 'admin', { digest_opted_out: true })
const MEMBER = row(3, 'Linus', 'member')
const APPROVED = row(4, 'Margaret', 'member', { digest_approved: true })

/** Any Approve button, whoever it is for. */
const ANY_ADD = /^Add .+ to the daily email$/

let sessionUserId = 1
let membersPayload: Row[] = []

function json(body: unknown) {
  return { ok: true, status: 200, json: async () => body } as unknown as Response
}

const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
  const url = String(input)
  if (url === '/api/auth/session') return json({ user: { id: sessionUserId } })
  if (url === '/api/team/members') return json(membersPayload)
  if (url === '/api/team/invites') return json([])
  throw new Error(`unexpected fetch in test: ${url}`)
})

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('fetch', fetchMock)
  sessionUserId = 1
  membersPayload = [OWNER, ADMIN, MEMBER, APPROVED]
})

/** The list item for a person, found by their name. */
function rowOf(name: string) {
  const item = screen.getByText(name).closest('li')
  if (!item) throw new Error(`no row for ${name}`)
  return within(item as HTMLElement)
}

/** Render as `userId` and wait until the viewer's own row shows its switch or status. */
async function renderAs(userId: number) {
  sessionUserId = userId
  render(<TeamSection />)
  await screen.findByText('Ada')
  // The session arrives separately from the list; wait for it to be applied.
  await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/auth/session'))
}

describe('Team, daily email, seen by an owner', () => {
  it('shows Approve on an unapproved member, and no switch on another admin row', async () => {
    await renderAs(1)
    await waitFor(() => expect(rowOf('Linus').getByRole('button', { name: 'Add Linus to the daily email' })).toBeInTheDocument())

    // Grace is an admin who turned it off. The owner sees the status, not a switch.
    expect(rowOf('Grace').queryByRole('switch')).toBeNull()
    expect(rowOf('Grace').getByText('Off')).toBeInTheDocument()
    expect(rowOf('Grace').queryByRole('button', { name: ANY_ADD })).toBeNull()

    // An approved member shows Approved with a way to take them off.
    expect(rowOf('Margaret').getByText('Approved')).toBeInTheDocument()
    expect(rowOf('Linus').getByRole('button', { name: 'Add Linus to the daily email' })).toHaveTextContent('Approve')
    // Its visible text says what it removes, so it is not confused with removing them from the workspace.
    expect(rowOf('Margaret').getByRole('button', { name: 'Remove Margaret from the daily email' })).toHaveTextContent(
      'Remove from email',
    )
    expect(rowOf('Margaret').getByRole('button', { name: 'Remove Margaret from the daily email' })).toBeInTheDocument()

    // The owner's own row has their own switch, on.
    expect(rowOf('Ada').getByRole('switch', { name: 'Daily email' })).toHaveAttribute('aria-checked', 'true')
    // Only one switch on the page: the owner's own.
    expect(screen.getAllByRole('switch')).toHaveLength(1)
  })

  it('approves a member and the row updates to Approved', async () => {
    h.setMemberDigestApprovedAction.mockResolvedValue({ ok: true })
    const user = userEvent.setup()
    await renderAs(1)
    const approve = await waitFor(() => rowOf('Linus').getByRole('button', { name: 'Add Linus to the daily email' }))

    await user.click(approve)

    expect(h.setMemberDigestApprovedAction).toHaveBeenCalledWith(3, true)
    await waitFor(() => expect(rowOf('Linus').getByText('Approved')).toBeInTheDocument())
    expect(rowOf('Linus').queryByRole('button', { name: 'Add Linus to the daily email' })).toBeNull()
  })

  it('removes an approved member from the daily email', async () => {
    h.setMemberDigestApprovedAction.mockResolvedValue({ ok: true })
    const user = userEvent.setup()
    await renderAs(1)
    const remove = await waitFor(() =>
      rowOf('Margaret').getByRole('button', { name: 'Remove Margaret from the daily email' }),
    )

    await user.click(remove)

    expect(h.setMemberDigestApprovedAction).toHaveBeenCalledWith(4, false)
    await waitFor(() => expect(rowOf('Margaret').getByRole('button', { name: 'Add Margaret to the daily email' })).toBeInTheDocument())
  })

  it('shows Approved · Off when an approved member turned it off, and keeps Remove', async () => {
    membersPayload = [OWNER, ADMIN, MEMBER, { ...APPROVED, digest_opted_out: true }]
    await renderAs(1)
    await waitFor(() => expect(rowOf('Margaret').getByText('Approved · Off')).toBeInTheDocument())
    expect(rowOf('Margaret').queryByText('Approved')).toBeNull()
    expect(rowOf('Margaret').getByRole('button', { name: 'Remove Margaret from the daily email' })).toBeInTheDocument()
  })

  it('shows the action error inline in that row only', async () => {
    h.setMemberDigestApprovedAction.mockResolvedValue({ ok: false, error: 'That person is not in this workspace.' })
    const user = userEvent.setup()
    await renderAs(1)
    const approve = await waitFor(() => rowOf('Linus').getByRole('button', { name: 'Add Linus to the daily email' }))

    await user.click(approve)

    await waitFor(() =>
      expect(rowOf('Linus').getByRole('alert')).toHaveTextContent('That person is not in this workspace.'),
    )
    expect(rowOf('Margaret').queryByRole('alert')).toBeNull()
    // Nothing changed: still not approved.
    expect(rowOf('Linus').getByRole('button', { name: 'Add Linus to the daily email' })).toBeInTheDocument()
  })
})

describe('Team, daily email, while a change is saving', () => {
  it('shows Saving and disables Approve until the action returns', async () => {
    let resolve!: (v: unknown) => void
    h.setMemberDigestApprovedAction.mockReturnValue(new Promise((r) => (resolve = r)))
    const user = userEvent.setup()
    await renderAs(1)
    const approve = await waitFor(() => rowOf('Linus').getByRole('button', { name: 'Add Linus to the daily email' }))

    await user.click(approve)

    await waitFor(() => expect(approve).toHaveTextContent('Saving…'))
    expect(approve).toBeDisabled()
    // Other rows are not affected.
    expect(rowOf('Margaret').getByRole('button', { name: 'Remove Margaret from the daily email' })).toBeEnabled()

    resolve({ ok: true })
    await waitFor(() => expect(rowOf('Linus').getByText('Approved')).toBeInTheDocument())
  })

  it('disables the switch until the action returns', async () => {
    let resolve!: (v: unknown) => void
    h.setMyDigestOptOutAction.mockReturnValue(new Promise((r) => (resolve = r)))
    const user = userEvent.setup()
    await renderAs(4)
    const toggle = await waitFor(() => rowOf('Margaret').getByRole('switch', { name: 'Daily email' }))

    await user.click(toggle)

    await waitFor(() => expect(toggle).toBeDisabled())
    // It does not flip until the save comes back.
    expect(toggle).toHaveAttribute('aria-checked', 'true')

    resolve({ ok: true })
    await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'false'))
    expect(toggle).toBeEnabled()
  })

  it('shows a clear message when the action cannot reach the server', async () => {
    h.setMemberDigestApprovedAction.mockRejectedValue(new Error('network'))
    const user = userEvent.setup()
    await renderAs(1)
    const approve = await waitFor(() => rowOf('Linus').getByRole('button', { name: 'Add Linus to the daily email' }))

    await user.click(approve)

    await waitFor(() =>
      expect(rowOf('Linus').getByRole('alert')).toHaveTextContent(
        'We could not save that change. Check your connection and try again.',
      ),
    )
    expect(approve).toBeEnabled()
  })
})

describe('Team, daily email, seen by an admin who is not the owner', () => {
  it('can approve and remove members, but gets no switch or Approve on the owner row', async () => {
    await renderAs(2)
    await waitFor(() =>
      expect(rowOf('Linus').getByRole('button', { name: 'Add Linus to the daily email' })).toBeInTheDocument(),
    )
    expect(rowOf('Margaret').getByRole('button', { name: 'Remove Margaret from the daily email' })).toHaveTextContent(
      'Remove from email',
    )
    expect(rowOf('Ada').queryByRole('switch')).toBeNull()
    expect(rowOf('Ada').queryByRole('button', { name: ANY_ADD })).toBeNull()
    expect(rowOf('Ada').getByText('On')).toBeInTheDocument()
  })
})

describe('Team, daily email, seen by a member', () => {
  it('shows a switch on their own row when approved, and none on anyone else', async () => {
    await renderAs(4)
    await waitFor(() =>
      expect(rowOf('Margaret').getByRole('switch', { name: 'Daily email' })).toHaveAttribute('aria-checked', 'true'),
    )
    expect(screen.getAllByRole('switch')).toHaveLength(1)
    expect(screen.queryByRole('button', { name: ANY_ADD })).toBeNull()
    // Other rows show status only.
    expect(rowOf('Ada').getByText('On')).toBeInTheDocument()
    expect(rowOf('Grace').getByText('Off')).toBeInTheDocument()
    expect(rowOf('Linus').getByText('Not added')).toBeInTheDocument()
  })

  it('sees Off, with no switch, on another approved member who turned it off', async () => {
    membersPayload = [OWNER, ADMIN, MEMBER, { ...APPROVED, digest_opted_out: true }]
    await renderAs(3)
    await waitFor(() => expect(rowOf('Margaret').getByText('Off')).toBeInTheDocument())
    expect(rowOf('Margaret').queryByRole('switch')).toBeNull()
    expect(rowOf('Margaret').queryByText('Approved · Off')).toBeNull()
  })

  it('shows Not added and no switch on their own row when not approved', async () => {
    await renderAs(3)
    await waitFor(() => expect(rowOf('Linus').getByText('Not added')).toBeInTheDocument())
    expect(screen.queryByRole('switch')).toBeNull()
    expect(screen.queryByRole('button', { name: ANY_ADD })).toBeNull()
  })

  it('turns their own copy off with the switch', async () => {
    h.setMyDigestOptOutAction.mockResolvedValue({ ok: true })
    const user = userEvent.setup()
    await renderAs(4)
    const toggle = await waitFor(() => rowOf('Margaret').getByRole('switch', { name: 'Daily email' }))

    await user.click(toggle)

    expect(h.setMyDigestOptOutAction).toHaveBeenCalledWith(true)
    await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'false'))
    expect(rowOf('Margaret').getByText('Off')).toBeInTheDocument()
  })

  it('shows the switch error inline and leaves it as it was', async () => {
    h.setMyDigestOptOutAction.mockResolvedValue({ ok: false, error: 'Could not save the daily email settings. Try again.' })
    const user = userEvent.setup()
    await renderAs(4)
    const toggle = await waitFor(() => rowOf('Margaret').getByRole('switch', { name: 'Daily email' }))

    await user.click(toggle)

    await waitFor(() =>
      expect(rowOf('Margaret').getByRole('alert')).toHaveTextContent('Could not save the daily email settings. Try again.'),
    )
    expect(toggle).toHaveAttribute('aria-checked', 'true')
  })
})

describe('Team, daily email, an admin turning their own copy back on', () => {
  it('calls the action with false and the switch turns on', async () => {
    h.setMyDigestOptOutAction.mockResolvedValue({ ok: true })
    const user = userEvent.setup()
    await renderAs(2)
    const toggle = await waitFor(() => rowOf('Grace').getByRole('switch', { name: 'Daily email' }))
    expect(toggle).toHaveAttribute('aria-checked', 'false')

    await user.click(toggle)

    expect(h.setMyDigestOptOutAction).toHaveBeenCalledWith(false)
    await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'true'))
  })
})
