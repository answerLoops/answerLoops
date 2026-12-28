import { createHmac, timingSafeEqual } from 'node:crypto'
import { signupContextEvents } from '@/lib/db/schema'
import type { getDb } from '@/lib/db/drizzle'

export const SIGNUP_CONTEXT_COOKIE = 'answerloops-signup-context'
export const SIGNUP_CONTEXT_MAX_AGE = 30 * 24 * 60 * 60
export const SIGNUP_CONTEXT_ID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i

function signupContextKey() {
  const key = process.env.SIGNUP_CONTEXT_KEY
  return key && /^[A-Za-z0-9_-]{32,256}$/.test(key) ? key : undefined
}

export function signupContextEnabled() {
  return Boolean(signupContextKey())
}

export function authenticateSignupContext(request: Request) {
  const key = signupContextKey()
  const supplied = request.headers.get('authorization')?.match(/^Bearer ([A-Za-z0-9_-]+)$/)?.[1]
  if (!key || !supplied) return false
  const expected = Buffer.from(key)
  const actual = Buffer.from(supplied)
  return expected.length === actual.length && timingSafeEqual(expected, actual)
}

type SignupTransaction = Parameters<Parameters<ReturnType<typeof getDb>['transaction']>[0]>[0]

export async function recordSignupContext(tx: SignupTransaction, context: string, workspaceId: number, email: string) {
  const key = signupContextKey()
  if (!key || !SIGNUP_CONTEXT_ID.test(context)) return
  const emailDigest = createHmac('sha256', key).update(email.trim().toLowerCase()).digest('hex')
  await tx.insert(signupContextEvents).values({ workspaceId, context, emailDigest }).onConflictDoNothing()
}
