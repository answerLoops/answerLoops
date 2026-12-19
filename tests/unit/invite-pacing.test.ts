import { beforeEach, describe, expect, it, vi } from 'vitest'

// A workspace's invites are paced per hour and per day. Once a limit is
// reached the invite is refused before anything is stored or sent. The email
// subject is one line whatever the workspace or inviter is called.

const h = vi.hoisted(() => ({
  requireOrgAccess: vi.fn(),
  rateLimitShared: vi.fn(),
  createInvitation: vi.fn(),
  send: vi.fn(),
  rows: [] as unknown[][],
}))

vi.mock('@/auth', () => ({ auth: vi.fn(), unstable_update: vi.fn() }))
vi.mock('next/cache', () => ({ refresh: vi.fn() }))
vi.mock('next/navigation', () => ({ redirect: vi.fn() }))
vi.mock('resend', () => ({
  Resend: class {
    emails = { send: h.send }
  },
}))
vi.mock('@/lib/auth/org', () => ({ requireOrgAccess: h.requireOrgAccess }))
vi.mock('@/lib/ratelimit', () => ({ rateLimitShared: h.rateLimitShared }))
vi.mock('@/lib/db/queries/invitations', () => ({
  createInvitation: h.createInvitation,
  getInvitationByToken: vi.fn(),
  revokeInvitation: vi.fn(),
}))
vi.mock('@/lib/db/queries/members', () => ({ isMember: vi.fn(async () => false), joinOrgFromInvitation: vi.fn(), removeMember: vi.fn() }))
vi.mock('@/lib/db/drizzle', () => {
  const chain = (): unknown => {
    const c: Record<string, unknown> = {}
    for (const k of ['select', 'from', 'where', 'limit']) c[k] = () => c
    c.then = (resolve: (v: unknown) => unknown) => resolve(h.rows.shift() ?? [])
    return c
  }
  return { getDb: () => ({ select: () => chain() }) }
})

import { sendInviteAction } from '@/lib/actions/invitations'

const form = (fields: Record<string, string>) => {
  const fd = new FormData()
  for (const [k, v] of Object.entries(fields)) fd.set(k, v)
  return fd
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv('RESEND_API_KEY', '<test-key>')
  h.rows = []
  h.requireOrgAccess.mockResolvedValue({ ok: true, orgId: 9, userId: 4, role: 'owner', userName: null })
  h.send.mockResolvedValue({ data: { id: 'e1' }, error: null })
})

describe('invite pacing', () => {
  it('checks the hourly and daily limits for the workspace before storing anything', async () => {
    h.rateLimitShared.mockResolvedValue({ ok: true, retryAfterMs: 0 })
    // existing-user lookup, org name, inviter
    h.rows = [[], [{ name: 'Acme' }], [{ name: 'Sam', email: 's@acme.example' }]]
    const result = await sendInviteAction(null, form({ email: 'new@example.com', role: 'member' }))
    expect(result).toMatchObject({ inviteUrl: expect.any(String) })
    expect(h.rateLimitShared.mock.calls.map((c) => [c[0], c[1]])).toEqual([
      ['invite-org-hour:9', 20],
      ['invite-org-day:9', 60],
    ])
    expect(h.createInvitation).toHaveBeenCalledTimes(1)
  })

  it('refuses once a limit is reached, without storing or sending', async () => {
    h.rateLimitShared.mockResolvedValueOnce({ ok: false, retryAfterMs: 12 * 60_000 })
    h.rows = [[]]
    const result = await sendInviteAction(null, form({ email: 'new@example.com', role: 'member' }))
    expect(result).toEqual({ error: 'Too many invites for now. Try again in 12 minutes.' })
    expect(h.createInvitation).not.toHaveBeenCalled()
    expect(h.send).not.toHaveBeenCalled()
  })

  it('says hours when the daily limit is the one reached', async () => {
    h.rateLimitShared
      .mockResolvedValueOnce({ ok: true, retryAfterMs: 0 })
      .mockResolvedValueOnce({ ok: false, retryAfterMs: 5 * 60 * 60_000 })
    h.rows = [[]]
    const result = await sendInviteAction(null, form({ email: 'new@example.com', role: 'member' }))
    expect(result).toEqual({ error: 'Too many invites for now. Try again in 5 hours.' })
    expect(h.createInvitation).not.toHaveBeenCalled()
  })

  it('sends a one-line subject whatever the names contain', async () => {
    h.rateLimitShared.mockResolvedValue({ ok: true, retryAfterMs: 0 })
    h.rows = [[], [{ name: 'Acme\r\nSupport' }], [{ name: 'Sam\nLee', email: 's@acme.example' }]]
    await sendInviteAction(null, form({ email: 'new@example.com', role: 'member' }))
    expect(h.send).toHaveBeenCalledWith(expect.objectContaining({ subject: 'Sam Lee invited you to Acme Support' }))
  })
})
