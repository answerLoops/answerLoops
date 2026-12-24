import { beforeEach, describe, expect, it, vi } from 'vitest'

// The pieces of lib/auth/pending-signup.ts: building the pending identity from
// a verified sign-in, reading it and the confirm request back out of untrusted
// token/update data, and creating the account once the person confirms.

const h = vi.hoisted(() => ({ provision: vi.fn(), record: vi.fn() }))
vi.mock('@/lib/auth/provision', () => ({ provisionUser: h.provision }))
vi.mock('@/lib/auth/terms-acceptance', () => ({ recordTermsAndStartTrial: h.record }))

import {
  completeSignup,
  pendingSignupFrom,
  readConfirmSignupRequest,
  readPendingSignup,
  type PendingSignup,
} from '@/lib/auth/pending-signup'

const pending: PendingSignup = {
  email: 'pat@example.test',
  name: 'Pat',
  image: null,
  provider: 'google',
  providerAccountId: 'g-sub',
}

beforeEach(() => {
  h.provision.mockReset().mockResolvedValue({ userId: 7, orgId: 11 })
  h.record.mockReset().mockResolvedValue(true)
})

describe('pendingSignupFrom', () => {
  it('normalizes the email and trims the provider account id', () => {
    expect(pendingSignupFrom(
      { email: '  Pat@Example.TEST ', name: 'Pat', image: 'https://example.test/p.png' },
      { provider: 'github', providerAccountId: ' 42 ' },
    )).toEqual({ email: 'pat@example.test', name: 'Pat', image: 'https://example.test/p.png', provider: 'github', providerAccountId: '42' })
  })

  it('fills a missing name and image with null', () => {
    expect(pendingSignupFrom({ email: 'pat@example.test' }, { provider: 'google', providerAccountId: 'g-sub' }))
      .toEqual({ ...pending, name: null })
  })

  it.each([
    ['no email', { email: null }, { provider: 'google', providerAccountId: 'g-sub' }],
    ['blank email', { email: '   ' }, { provider: 'google', providerAccountId: 'g-sub' }],
    ['no account id', { email: 'pat@example.test' }, { provider: 'google', providerAccountId: null }],
    ['blank account id', { email: 'pat@example.test' }, { provider: 'google', providerAccountId: '  ' }],
  ])('returns null for %s', (_name, user, account) => {
    expect(pendingSignupFrom(user, account)).toBeNull()
  })
})

describe('readPendingSignup', () => {
  it('reads back a stored pending sign-up', () => {
    expect(readPendingSignup({ ...pending })).toEqual(pending)
  })

  it('keeps only the known fields and nulls a non-string name or image', () => {
    expect(readPendingSignup({ ...pending, name: 5, image: {}, userId: 3, orgId: 1 })).toEqual({ ...pending, name: null, image: null })
  })

  it.each([
    ['undefined', undefined],
    ['null', null],
    ['a string', 'pat@example.test'],
    ['missing email', { ...pending, email: undefined }],
    ['empty email', { ...pending, email: '' }],
    ['missing provider', { ...pending, provider: undefined }],
    ['non-string account id', { ...pending, providerAccountId: 42 }],
    ['empty account id', { ...pending, providerAccountId: '' }],
  ])('returns null for %s', (_name, value) => {
    expect(readPendingSignup(value)).toBeNull()
  })
})

describe('readConfirmSignupRequest', () => {
  it('reads the product-updates choice and nothing else', () => {
    expect(readConfirmSignupRequest({ confirmSignup: { marketing: true, email: 'other@example.test' }, orgId: 1 }))
      .toEqual({ confirmSignup: { marketing: true } })
  })

  it('treats anything but a literal true as no product updates', () => {
    expect(readConfirmSignupRequest({ confirmSignup: { marketing: 'true' } })).toEqual({ confirmSignup: { marketing: false } })
    expect(readConfirmSignupRequest({ confirmSignup: {} })).toEqual({ confirmSignup: { marketing: false } })
  })

  it.each([
    ['undefined', undefined],
    ['null', null],
    ['an org switch', { orgId: 3 }],
    ['an onboarded update', { onboarded: true }],
    ['a non-object confirm', { confirmSignup: true }],
    ['a null confirm', { confirmSignup: null }],
  ])('returns null for %s', (_name, value) => {
    expect(readConfirmSignupRequest(value)).toBeNull()
  })
})

describe('completeSignup', () => {
  it('creates the account for the pending identity, then records the terms and starts the trial', async () => {
    expect(await completeSignup(pending, { marketing: true })).toEqual({ userId: 7, orgId: 11 })

    expect(h.provision).toHaveBeenCalledWith('pat@example.test', 'Pat', null, 'google', 'g-sub', { createIfMissing: true })
    expect(h.record).toHaveBeenCalledWith({ userId: 7, marketing: true, trigger: 'new-account' })
    expect(h.provision.mock.invocationCallOrder[0]).toBeLessThan(h.record.mock.invocationCallOrder[0])
  })

  it('passes the product-updates choice through as given', async () => {
    await completeSignup(pending, { marketing: false })
    expect(h.record).toHaveBeenCalledWith({ userId: 7, marketing: false, trigger: 'new-account' })
  })

  it('throws when the account disappeared before the terms could be recorded', async () => {
    h.record.mockResolvedValue(false)
    await expect(completeSignup(pending, { marketing: false })).rejects.toThrow()
  })

  it('records nothing when creating the account fails', async () => {
    h.provision.mockRejectedValue(new Error('Email collision: account was created with github'))
    await expect(completeSignup(pending, { marketing: false })).rejects.toThrow('Email collision')
    expect(h.record).not.toHaveBeenCalled()
  })
})
