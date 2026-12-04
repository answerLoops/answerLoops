import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * lib/actions/digest.ts: the daily email settings. Any member can read the
 * schedule; only owners and admins can change it or add members to the email.
 * Anyone can turn it off for themselves. Every write is scoped to the session's
 * workspace, and the target user for an approval must belong to it. Server
 * actions are public endpoints, so the arguments are checked at runtime too.
 */

const h = vi.hoisted(() => ({
  requireOrgAccess: vi.fn(),
  getDigestSchedule: vi.fn(),
  getMembershipDigestState: vi.fn(),
  updateDigestSchedule: vi.fn(),
  setMemberDigestApproved: vi.fn(),
  setMyDigestOptOut: vi.fn(),
  refresh: vi.fn(),
  loggerError: vi.fn(),
}))

vi.mock('@/lib/auth/org', () => ({ requireOrgAccess: h.requireOrgAccess }))
vi.mock('@/lib/db/queries/digest-settings', () => ({
  getDigestSchedule: h.getDigestSchedule,
  getMembershipDigestState: h.getMembershipDigestState,
  updateDigestSchedule: h.updateDigestSchedule,
  setMemberDigestApproved: h.setMemberDigestApproved,
  setMyDigestOptOut: h.setMyDigestOptOut,
}))
vi.mock('next/cache', () => ({ refresh: h.refresh }))
vi.mock('@/lib/logger', () => ({ logger: { error: h.loggerError, info: vi.fn(), warn: vi.fn(), debug: vi.fn() } }))
vi.mock('@/auth', () => ({ auth: vi.fn() }))
vi.mock('@/lib/db/drizzle', () => ({ getDb: vi.fn() }))

const ORG_ID = 7
const CALLER_ID = 11
const TARGET_ID = 23

const asRole = (role: 'owner' | 'admin' | 'member') =>
  h.requireOrgAccess.mockResolvedValue({ ok: true, orgId: ORG_ID, userId: CALLER_ID, role, userName: 'Pat' })

const unauthenticated = () => h.requireOrgAccess.mockResolvedValue({ ok: false, error: 'Unauthorized' })

const form = (fields: Record<string, string>) => {
  const fd = new FormData()
  for (const [k, v] of Object.entries(fields)) fd.set(k, v)
  return fd
}

const actions = () => import('@/lib/actions/digest')

const NO_WRITES = () => {
  expect(h.updateDigestSchedule).not.toHaveBeenCalled()
  expect(h.setMemberDigestApproved).not.toHaveBeenCalled()
  expect(h.setMyDigestOptOut).not.toHaveBeenCalled()
}

beforeEach(() => {
  vi.clearAllMocks()
  h.getDigestSchedule.mockResolvedValue({ timeZone: 'America/New_York', hour: 9, days: 'every_day' })
  h.getMembershipDigestState.mockResolvedValue({ role: 'member', digestApproved: false, digestOptedOut: false })
  h.updateDigestSchedule.mockResolvedValue(true)
  h.setMemberDigestApproved.mockResolvedValue(true)
  h.setMyDigestOptOut.mockResolvedValue(true)
})

describe('getDigestScheduleAction', () => {
  it('lets a member read the schedule without managing it', async () => {
    asRole('member')
    h.getMembershipDigestState.mockResolvedValue({ role: 'member', digestApproved: true, digestOptedOut: false })
    const { getDigestScheduleAction } = await actions()
    const { DIGEST_TIME_ZONES } = await import('@/lib/digest/schedule')

    const result = await getDigestScheduleAction()

    expect(result).toEqual({
      schedule: { timeZone: 'America/New_York', hour: 9, days: 'every_day' },
      canManage: false,
      timeZones: DIGEST_TIME_ZONES,
      me: { userId: CALLER_ID, role: 'member', digestApproved: true, digestOptedOut: false },
    })
    expect(h.getDigestSchedule).toHaveBeenCalledWith(ORG_ID)
    expect(h.getMembershipDigestState).toHaveBeenCalledWith(ORG_ID, CALLER_ID)
  })

  it.each(['owner', 'admin'] as const)('tells an %s they can manage it', async (role) => {
    asRole(role)
    h.getMembershipDigestState.mockResolvedValue({ role, digestApproved: false, digestOptedOut: true })
    const { getDigestScheduleAction } = await actions()
    const result = await getDigestScheduleAction()
    expect(result?.canManage).toBe(true)
    expect(result?.me).toEqual({ userId: CALLER_ID, role, digestApproved: false, digestOptedOut: true })
  })

  it('returns null for an unauthenticated caller and reads nothing', async () => {
    unauthenticated()
    const { getDigestScheduleAction } = await actions()
    expect(await getDigestScheduleAction()).toBeNull()
    expect(h.getDigestSchedule).not.toHaveBeenCalled()
  })

  it('returns null when the workspace row is gone', async () => {
    asRole('owner')
    h.getDigestSchedule.mockResolvedValue(null)
    const { getDigestScheduleAction } = await actions()
    expect(await getDigestScheduleAction()).toBeNull()
  })
})

describe('updateDigestScheduleAction', () => {
  const valid = { timeZone: 'America/Chicago', hour: '7', days: 'weekdays' }

  it('refuses a member and writes nothing', async () => {
    asRole('member')
    const { updateDigestScheduleAction } = await actions()
    expect(await updateDigestScheduleAction(null, form(valid))).toEqual({
      ok: false,
      error: 'Only owners and admins can change the daily email.',
    })
    NO_WRITES()
  })

  it.each(['owner', 'admin'] as const)('saves the schedule for an %s, for their own workspace', async (role) => {
    asRole(role)
    const { updateDigestScheduleAction } = await actions()
    expect(await updateDigestScheduleAction(null, form(valid))).toEqual({ ok: true })
    expect(h.updateDigestSchedule).toHaveBeenCalledTimes(1)
    expect(h.updateDigestSchedule).toHaveBeenCalledWith(ORG_ID, {
      timeZone: 'America/Chicago',
      hour: 7,
      days: 'weekdays',
    })
    expect(h.refresh).toHaveBeenCalled()
  })

  it('refuses a time zone that is not in the list and writes nothing', async () => {
    asRole('admin')
    const { updateDigestScheduleAction } = await actions()
    expect(await updateDigestScheduleAction(null, form({ ...valid, timeZone: 'Mars/Base' }))).toEqual({
      ok: false,
      error: 'Pick a time zone from the list.',
    })
    NO_WRITES()
  })

  it.each([
    ['an hour out of range', { ...valid, hour: '24' }],
    ['a fractional hour', { ...valid, hour: '7.5' }],
    ['an unknown days value', { ...valid, days: 'monthly' }],
  ])('refuses %s and writes nothing', async (_label, fields) => {
    asRole('owner')
    const { updateDigestScheduleAction } = await actions()
    const result = await updateDigestScheduleAction(null, form(fields))
    expect(result.ok).toBe(false)
    expect(result.error).toBeTruthy()
    NO_WRITES()
  })

  it('refuses a missing field and writes nothing', async () => {
    asRole('owner')
    const { updateDigestScheduleAction } = await actions()
    const result = await updateDigestScheduleAction(null, form({ timeZone: 'UTC', hour: '9' }))
    expect(result.ok).toBe(false)
    NO_WRITES()
  })

  it('refuses something that is not a form', async () => {
    asRole('owner')
    const { updateDigestScheduleAction } = await actions()
    const result = await updateDigestScheduleAction(null, valid as unknown as FormData)
    expect(result.ok).toBe(false)
    NO_WRITES()
  })

  it('reports a failed write without the details', async () => {
    asRole('owner')
    h.updateDigestSchedule.mockRejectedValue(new Error('connection reset'))
    const { updateDigestScheduleAction } = await actions()
    const result = await updateDigestScheduleAction(null, form(valid))
    expect(result.ok).toBe(false)
    expect(result.error).not.toContain('connection reset')
    expect(h.loggerError).toHaveBeenCalled()
  })

  it('reports a workspace row that was not updated', async () => {
    asRole('owner')
    h.updateDigestSchedule.mockResolvedValue(false)
    const { updateDigestScheduleAction } = await actions()
    expect((await updateDigestScheduleAction(null, form(valid))).ok).toBe(false)
  })
})

describe('setMemberDigestApprovedAction', () => {
  it('refuses a member and writes nothing', async () => {
    asRole('member')
    const { setMemberDigestApprovedAction } = await actions()
    const result = await setMemberDigestApprovedAction(TARGET_ID, true)
    expect(result.ok).toBe(false)
    expect(result.error).toBe('Only owners and admins can change the daily email.')
    NO_WRITES()
  })

  it('refuses a user who is not in this workspace and writes nothing', async () => {
    asRole('owner')
    h.getMembershipDigestState.mockResolvedValue(null)
    const { setMemberDigestApprovedAction } = await actions()
    expect(await setMemberDigestApprovedAction(TARGET_ID, true)).toEqual({
      ok: false,
      error: 'That person is not in this workspace.',
    })
    expect(h.getMembershipDigestState).toHaveBeenCalledWith(ORG_ID, TARGET_ID)
    NO_WRITES()
  })

  it.each(['owner', 'admin'])('refuses an %s target, who gets it already', async (targetRole) => {
    asRole('admin')
    h.getMembershipDigestState.mockResolvedValue({ role: targetRole, digestApproved: false, digestOptedOut: false })
    const { setMemberDigestApprovedAction } = await actions()
    expect(await setMemberDigestApprovedAction(TARGET_ID, true)).toEqual({
      ok: false,
      error: 'Owners and admins get it already.',
    })
    NO_WRITES()
  })

  it.each([true, false])('sets approved=%s for that member in this workspace only', async (approved) => {
    asRole('admin')
    const { setMemberDigestApprovedAction } = await actions()
    expect(await setMemberDigestApprovedAction(TARGET_ID, approved)).toEqual({ ok: true })
    expect(h.setMemberDigestApproved).toHaveBeenCalledTimes(1)
    expect(h.setMemberDigestApproved).toHaveBeenCalledWith(ORG_ID, TARGET_ID, approved)
    expect(h.refresh).toHaveBeenCalled()
  })

  it('says the person is not in the workspace when they leave before the write', async () => {
    asRole('owner')
    h.setMemberDigestApproved.mockResolvedValue(false)
    const { setMemberDigestApprovedAction } = await actions()
    expect(await setMemberDigestApprovedAction(TARGET_ID, true)).toEqual({
      ok: false,
      error: 'That person is not in this workspace.',
    })
  })

  it('reports a failed write without the details', async () => {
    asRole('owner')
    h.setMemberDigestApproved.mockRejectedValue(new Error('connection reset'))
    const { setMemberDigestApprovedAction } = await actions()
    const result = await setMemberDigestApprovedAction(TARGET_ID, true)
    expect(result.ok).toBe(false)
    expect(result.error).not.toContain('connection reset')
    expect(h.loggerError).toHaveBeenCalled()
  })

  it.each([
    ['a string user id', '23', true],
    ['a fractional user id', 23.5, true],
    ['a zero user id', 0, true],
    ['a negative user id', -4, true],
    ['NaN', Number.NaN, true],
    ['an unsafe integer', Number.MAX_SAFE_INTEGER + 1, true],
    ['a string flag', TARGET_ID, 'true'],
    ['a numeric flag', TARGET_ID, 1],
    ['a missing flag', TARGET_ID, undefined],
  ])('refuses %s and writes nothing', async (_label, userId, approved) => {
    asRole('owner')
    const { setMemberDigestApprovedAction } = await actions()
    const result = await setMemberDigestApprovedAction(userId as number, approved as boolean)
    expect(result.ok).toBe(false)
    expect(h.getMembershipDigestState).not.toHaveBeenCalled()
    NO_WRITES()
  })
})

describe('setMyDigestOptOutAction', () => {
  it.each([true, false])('sets opted out=%s on the caller own membership only', async (optedOut) => {
    asRole('member')
    const { setMyDigestOptOutAction } = await actions()
    expect(await setMyDigestOptOutAction(optedOut)).toEqual({ ok: true })
    expect(h.setMyDigestOptOut).toHaveBeenCalledTimes(1)
    expect(h.setMyDigestOptOut).toHaveBeenCalledWith(ORG_ID, CALLER_ID, optedOut)
    expect(h.setMemberDigestApproved).not.toHaveBeenCalled()
    expect(h.refresh).toHaveBeenCalled()
  })

  it.each(['owner', 'admin'] as const)('lets an %s turn it off for themselves', async (role) => {
    asRole(role)
    const { setMyDigestOptOutAction } = await actions()
    expect(await setMyDigestOptOutAction(true)).toEqual({ ok: true })
    expect(h.setMyDigestOptOut).toHaveBeenCalledWith(ORG_ID, CALLER_ID, true)
  })

  it.each([['a string', 'true'], ['a number', 0], ['null', null], ['an object', { optedOut: true }]])(
    'refuses %s and writes nothing',
    async (_label, value) => {
      asRole('member')
      const { setMyDigestOptOutAction } = await actions()
      expect((await setMyDigestOptOutAction(value as unknown as boolean)).ok).toBe(false)
      NO_WRITES()
    }
  )

  it('reports a failed write without the details', async () => {
    asRole('member')
    h.setMyDigestOptOut.mockRejectedValue(new Error('connection reset'))
    const { setMyDigestOptOutAction } = await actions()
    const result = await setMyDigestOptOutAction(true)
    expect(result.ok).toBe(false)
    expect(result.error).not.toContain('connection reset')
  })
})

describe('an unauthenticated caller', () => {
  it('gets ok:false from every action and nothing is written', async () => {
    unauthenticated()
    const mod = await actions()
    const results = await Promise.all([
      mod.updateDigestScheduleAction(null, form({ timeZone: 'UTC', hour: '9', days: 'every_day' })),
      mod.setMemberDigestApprovedAction(TARGET_ID, true),
      mod.setMyDigestOptOutAction(true),
    ])
    for (const result of results) {
      expect(result.ok).toBe(false)
      expect(result.error).toBe('Unauthorized')
    }
    expect(await mod.getDigestScheduleAction()).toBeNull()
    expect(h.getMembershipDigestState).not.toHaveBeenCalled()
    NO_WRITES()
  })
})
