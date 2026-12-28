import { provisionUser } from '@/lib/auth/provision'
import { recordTermsAndStartTrial } from '@/lib/auth/terms-acceptance'

/**
 * A verified sign-in from someone who has no account yet.
 *
 * Signing in with an identity we have never seen used to create the account,
 * its workspace and its membership on the spot, before the person had done
 * anything in the app. Picking the wrong account in the provider's chooser was
 * enough to make one. Now sign-in only carries the verified identity in the
 * (encrypted) session token, and the access gate in auth.ts holds the session
 * on /accept-terms, where the person sees which address they signed in with
 * and either creates the account or backs out. Backing out signs them out and
 * leaves nothing behind, because nothing was written.
 *
 * The identity comes from the provider's verified callback and lives only in
 * the token, so the browser cannot change which account is created.
 */
export interface PendingSignup {
  email: string
  name: string | null
  image: string | null
  provider: string
  providerAccountId: string
}

export function pendingSignupFrom(
  user: { email?: string | null; name?: string | null; image?: string | null },
  account: { provider: string; providerAccountId?: string | null },
): PendingSignup | null {
  const email = user.email?.trim().toLowerCase()
  const providerAccountId = account.providerAccountId?.trim()
  if (!email || !providerAccountId) return null
  return {
    email,
    name: user.name ?? null,
    image: user.image ?? null,
    provider: account.provider,
    providerAccountId,
  }
}

/** Narrows a value read back out of a session token. */
export function readPendingSignup(value: unknown): PendingSignup | null {
  if (!value || typeof value !== 'object') return null
  const v = value as Record<string, unknown>
  if (typeof v.email !== 'string' || !v.email) return null
  if (typeof v.provider !== 'string' || !v.provider) return null
  if (typeof v.providerAccountId !== 'string' || !v.providerAccountId) return null
  return {
    email: v.email,
    name: typeof v.name === 'string' ? v.name : null,
    image: typeof v.image === 'string' ? v.image : null,
    provider: v.provider,
    providerAccountId: v.providerAccountId,
  }
}

/**
 * The session-update payload that asks to create the account. Sent by the
 * confirm step's server action (lib/actions/terms.ts). The payload decides
 * only the product-updates choice; who the account is for always comes from
 * the token.
 */
export interface ConfirmSignupRequest {
  confirmSignup: { marketing: boolean }
}

export function readConfirmSignupRequest(value: unknown): ConfirmSignupRequest | null {
  if (!value || typeof value !== 'object') return null
  const confirm = (value as Record<string, unknown>).confirmSignup
  if (!confirm || typeof confirm !== 'object') return null
  return { confirmSignup: { marketing: (confirm as Record<string, unknown>).marketing === true } }
}

/**
 * Creates the account for a confirmed pending sign-up: the user, their first
 * workspace and its owner membership, then records the terms and starts the
 * trial. Safe to repeat: a second call finds the account the first one made,
 * acceptance is never overwritten, and the trial ledger refuses a second trial.
 */
export async function completeSignup(
  pending: PendingSignup,
  choices: { marketing: boolean },
  signupContext?: string,
): Promise<{ userId: number; orgId: number }> {
  const account = await provisionUser(
    pending.email,
    pending.name,
    pending.image,
    pending.provider,
    pending.providerAccountId,
    { createIfMissing: true, ...(signupContext ? { signupContext } : {}) },
  )
  const recorded = await recordTermsAndStartTrial({
    userId: account.userId,
    marketing: choices.marketing,
    trigger: 'new-account',
  })
  if (!recorded) throw new Error('Account was removed while it was being created')
  return account
}
