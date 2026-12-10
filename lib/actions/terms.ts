'use server'

import { redirect } from 'next/navigation'
import { auth, signOut, unstable_update } from '@/auth'
import { safeNextPath } from '@/lib/auth/next-path'
import { recordTermsAndStartTrial } from '@/lib/auth/terms-acceptance'
import type { ConfirmSignupRequest } from '@/lib/auth/pending-signup'

interface AcceptTermsInput {
  terms: boolean
  marketing: boolean
  callbackUrl?: string | null
}

const TERMS_REQUIRED = 'Please accept the Terms of Service and Privacy Policy to continue.'

/**
 * Records the terms acceptance for the signed-in person, starts their free
 * trial, and sends them on.
 *
 * For an account that already exists but has not accepted the terms. A new
 * person goes through confirmSignup below instead.
 *
 * The terms are required here on the server, not just by the disabled button:
 * a request without them records nothing and starts nothing.
 */
export async function acceptTerms(input: AcceptTermsInput): Promise<{ error: string } | void> {
  if (input.terms !== true) return { error: TERMS_REQUIRED }

  const session = await auth()
  const userId = Number(session?.user?.id)
  if (!session?.user || !Number.isInteger(userId) || userId < 1) redirect('/login')

  const recorded = await recordTermsAndStartTrial({
    userId,
    marketing: input.marketing === true,
    // The account already exists; it is only now accepting the terms.
    trigger: 'existing-account',
  })
  if (!recorded) redirect('/login')

  redirect(safeNextPath(input.callbackUrl))
}

/**
 * Creates the account for someone who signed in with an identity that has no
 * account yet, once they have said they want one and accepted the terms.
 *
 * The account is created by the session update itself (auth.ts, jwt callback),
 * because the verified identity it is for lives only in the session token. The
 * returned session shows whether it worked: a session still marked pending
 * means the account was not created, and the person is told so rather than
 * being sent on to a page that would only bring them back here.
 */
export async function confirmSignup(input: AcceptTermsInput): Promise<{ error: string } | void> {
  if (input.terms !== true) return { error: TERMS_REQUIRED }

  const session = await auth()
  if (!session?.user) redirect('/login')
  // Already has an account: nothing to create, so carry on as acceptTerms would.
  if (!session.pendingSignup) return acceptTerms(input)

  const request: ConfirmSignupRequest = { confirmSignup: { marketing: input.marketing === true } }
  const updated = await unstable_update(request as unknown as Parameters<typeof unstable_update>[0])
  if (!updated?.user || updated.pendingSignup) {
    return { error: 'We could not create your account. Try again, or contact hello@answerloops.com for help.' }
  }

  redirect(safeNextPath(input.callbackUrl))
}

/**
 * Backs out of creating an account: signs the person out so they can choose a
 * different one. A pending sign-up has written nothing, so nothing is left.
 */
export async function cancelSignup(): Promise<void> {
  await signOut({ redirectTo: '/login' })
}
