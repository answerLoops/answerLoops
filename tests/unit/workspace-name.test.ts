import { beforeEach, describe, expect, it, vi } from 'vitest'

// The workspace name rule (#818): 1 to 48 characters after trimming, the same
// in onboarding and Settings, checked on the server. Only owners and admins can
// change it; everyone in the workspace can read it.

const h = vi.hoisted(() => ({
  requireOrgAccess: vi.fn(),
  updateOrgName: vi.fn(),
  getOrg: vi.fn(),
}))

vi.mock('@/auth', () => ({ unstable_update: vi.fn() }))
vi.mock('@/lib/auth/org', () => ({ requireOrgAccess: h.requireOrgAccess }))
vi.mock('@/lib/db/queries/orgs', () => ({
  updateOrgName: h.updateOrgName,
  setOrgOnboarded: vi.fn(),
  getOrg: h.getOrg,
}))

import { WORKSPACE_NAME_MAX, workspaceNameSchema } from '@/lib/workspace/name'
import { updateWorkspaceNameAction } from '@/lib/actions/onboarding'
import { getWorkspaceNameAction } from '@/lib/actions/workspace'

const ok = (role: string, orgId = 7) => ({ ok: true, orgId, userId: 1, role, userName: null })
const form = (name: string) => {
  const fd = new FormData()
  fd.set('name', name)
  return fd
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('workspace name rule', () => {
  it('allows up to 48 characters', () => {
    expect(WORKSPACE_NAME_MAX).toBe(48)
    expect(workspaceNameSchema.safeParse('a'.repeat(48)).success).toBe(true)
    const tooLong = workspaceNameSchema.safeParse('a'.repeat(49))
    expect(tooLong.success).toBe(false)
    expect(tooLong.error?.issues[0].message).toBe('Keep the workspace name to 48 characters or fewer.')
  })

  it('trims spaces at either end before checking', () => {
    expect(workspaceNameSchema.parse('  Acme Support  ')).toBe('Acme Support')
    expect(workspaceNameSchema.safeParse(` ${'a'.repeat(48)} `).success).toBe(true)
  })

  it('refuses an empty or spaces-only name', () => {
    for (const value of ['', '    ']) {
      const result = workspaceNameSchema.safeParse(value)
      expect(result.success).toBe(false)
      expect(result.error?.issues[0].message).toBe('Type a name for your workspace.')
    }
  })

  it('refuses line breaks, tabs and hidden characters inside the name', () => {
    for (const value of [
      'Acme\nSupport',
      'Acme\r\nSupport',
      'Acme\tSupport',
      'Acme\u0000Support',
      'Acme\u007fSupport',
      'Acme\u2028Support',
      'Acme\u202eSupport',
      'Acme\u2066Support',
    ]) {
      const result = workspaceNameSchema.safeParse(value)
      expect(result.success, JSON.stringify(value)).toBe(false)
      expect(result.error?.issues[0].message).toBe(
        'Keep the workspace name on one line, without tabs or hidden characters.',
      )
    }
  })

  it('still accepts names in any language, with accents, emoji and punctuation', () => {
    for (const value of ['Café Müller & Söhne', 'サポートチーム', 'Acme (EU) — Help 🚀', "O'Brien's Help Desk"]) {
      expect(workspaceNameSchema.safeParse(value).success, value).toBe(true)
    }
  })

  it('trims a trailing line break from a pasted name instead of refusing it', () => {
    expect(workspaceNameSchema.parse('Acme Support\n')).toBe('Acme Support')
  })
})

describe('saving the workspace name', () => {
  it('saves the trimmed name for an owner or admin', async () => {
    for (const role of ['owner', 'admin']) {
      h.requireOrgAccess.mockResolvedValueOnce(ok(role, 12))
      expect(await updateWorkspaceNameAction(null, form('  Northwind Help Desk '))).toBeNull()
      expect(h.updateOrgName).toHaveBeenLastCalledWith(12, 'Northwind Help Desk')
    }
    expect(h.requireOrgAccess).toHaveBeenCalledWith(['owner', 'admin'])
  })

  it('refuses a 49-character name and leaves the stored name alone', async () => {
    h.requireOrgAccess.mockResolvedValue(ok('owner'))
    expect(await updateWorkspaceNameAction(null, form('a'.repeat(49)))).toEqual({
      error: 'Keep the workspace name to 48 characters or fewer.',
    })
    expect(h.updateOrgName).not.toHaveBeenCalled()
  })

  it('refuses a name with a line break and leaves the stored name alone', async () => {
    h.requireOrgAccess.mockResolvedValue(ok('owner'))
    expect(await updateWorkspaceNameAction(null, form('Acme\nSupport'))).toEqual({
      error: 'Keep the workspace name on one line, without tabs or hidden characters.',
    })
    expect(h.updateOrgName).not.toHaveBeenCalled()
  })

  it('refuses a spaces-only name', async () => {
    h.requireOrgAccess.mockResolvedValue(ok('owner'))
    expect(await updateWorkspaceNameAction(null, form('   '))).toEqual({ error: 'Type a name for your workspace.' })
    expect(h.updateOrgName).not.toHaveBeenCalled()
  })

  it('refuses a member', async () => {
    h.requireOrgAccess.mockResolvedValue({ ok: false, error: 'Forbidden' })
    expect(await updateWorkspaceNameAction(null, form('Acme'))).toEqual({ error: 'Forbidden' })
    expect(h.updateOrgName).not.toHaveBeenCalled()
  })
})

describe('reading the workspace name', () => {
  it('returns the name and whether the caller can change it', async () => {
    h.getOrg.mockResolvedValue({ id: 7, name: 'Acme Support' })
    for (const [role, canManage] of [['owner', true], ['admin', true], ['member', false]] as const) {
      h.requireOrgAccess.mockResolvedValueOnce(ok(role))
      expect(await getWorkspaceNameAction()).toEqual({ name: 'Acme Support', canManage })
    }
    // Reading needs membership only, not a particular role.
    for (const call of h.requireOrgAccess.mock.calls) expect(call).toEqual([])
    expect(h.getOrg).toHaveBeenCalledWith(7)
  })

  it('returns a name longer than 48 characters as it is stored', async () => {
    const legacy = 'L'.repeat(70)
    h.getOrg.mockResolvedValue({ id: 7, name: legacy })
    h.requireOrgAccess.mockResolvedValue(ok('owner'))
    expect(await getWorkspaceNameAction()).toEqual({ name: legacy, canManage: true })
  })

  it('returns null without access or without a workspace', async () => {
    h.requireOrgAccess.mockResolvedValueOnce({ ok: false, error: 'Unauthorized' })
    expect(await getWorkspaceNameAction()).toBeNull()
    h.requireOrgAccess.mockResolvedValueOnce(ok('owner'))
    h.getOrg.mockResolvedValueOnce(null)
    expect(await getWorkspaceNameAction()).toBeNull()
  })
})
