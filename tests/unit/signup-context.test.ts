import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { authenticateSignupContext, recordSignupContext } from '@/lib/auth/signup-context'
import { signupContextEvents } from '@/lib/db/schema'

afterEach(() => vi.unstubAllEnvs())

it('requires an exact server-side credential for event access', () => {
  const key = randomBytes(32).toString('base64url')
  const makeRequest = (token?: string) => new Request('https://app.example.test/api/signup-context', {
    headers: token ? { authorization: `Bearer ${token}` } : {},
  })
  vi.stubEnv('SIGNUP_CONTEXT_KEY', '')
  expect(authenticateSignupContext(makeRequest(key))).toBe(false)
  vi.stubEnv('SIGNUP_CONTEXT_KEY', key)
  expect(authenticateSignupContext(makeRequest())).toBe(false)
  expect(authenticateSignupContext(makeRequest(randomBytes(32).toString('base64url')))).toBe(false)
  expect(authenticateSignupContext(makeRequest(key))).toBe(true)
})

it('records a signup with a keyed email digest and rejects invalid contexts', async () => {
  const key = randomBytes(32).toString('base64url')
  vi.stubEnv('SIGNUP_CONTEXT_KEY', key)
  const write = vi.fn()
  const values = vi.fn(() => ({ onConflictDoNothing: write }))
  const insert = vi.fn(() => ({ values }))
  const tx = { insert } as unknown as Parameters<typeof recordSignupContext>[0]
  const context = randomUUID()
  await recordSignupContext(tx, 'invalid', 42, 'person@example.test')
  expect(write).not.toHaveBeenCalled()
  await recordSignupContext(tx, context, 42, '  Person@Example.test ')
  expect(insert).toHaveBeenCalledWith(signupContextEvents)
  expect(values).toHaveBeenCalledWith({
    workspaceId: 42, context, emailDigest: createHmac('sha256', key).update('person@example.test').digest('hex'),
  })
  expect(write).toHaveBeenCalledOnce()
})
