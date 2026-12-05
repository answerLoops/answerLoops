import { describe, expect, it } from 'vitest'
import { DIGEST_ADMIN_ROLES, isDigestRecipient, recipientKind } from '@/lib/digest/recipients'

/**
 * Who receives the daily email: owners and admins always do unless they turned
 * it off, a member only when an admin added them, and turning it off wins over
 * everything else. Any role the app does not know is treated like a member.
 */

describe('isDigestRecipient', () => {
  it.each([
    // role, approved, optedOut, expected
    ['owner', false, false, true],
    ['owner', true, false, true],
    ['owner', false, true, false],
    ['owner', true, true, false],
    ['admin', false, false, true],
    ['admin', true, false, true],
    ['admin', false, true, false],
    ['admin', true, true, false],
    ['member', false, false, false],
    ['member', true, false, true],
    ['member', false, true, false],
    ['member', true, true, false],
    ['viewer', false, false, false],
    ['viewer', true, false, true],
    ['viewer', true, true, false],
    ['', false, false, false],
    ['Owner', false, false, false],
  ] as const)('role %j, approved %s, opted out %s -> %s', (role, digestApproved, digestOptedOut, expected) => {
    expect(isDigestRecipient({ role, digestApproved, digestOptedOut })).toBe(expected)
  })
})

describe('recipientKind', () => {
  it.each([
    ['owner', 'admin'],
    ['admin', 'admin'],
    ['member', 'member'],
    ['viewer', 'member'],
    ['', 'member'],
    ['Admin', 'member'],
  ] as const)('maps %j to %s', (role, kind) => {
    expect(recipientKind(role)).toBe(kind)
  })
})

describe('DIGEST_ADMIN_ROLES', () => {
  it('is exactly owner and admin', () => {
    expect([...DIGEST_ADMIN_ROLES]).toEqual(['owner', 'admin'])
  })
})
