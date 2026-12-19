import type { DefaultSession } from 'next-auth'

declare module 'next-auth' {
  interface Session extends DefaultSession {
    /** Active org for this session. Defaults to 1 (Default Workspace). */
    orgId: number
    /** True once the user has completed the onboarding wizard. Stored in the JWT so a DB wipe doesn't force re-onboarding. */
    onboarded?: boolean
    /**
     * Set while a verified sign-in has no account yet and the person has not
     * confirmed one (lib/auth/pending-signup.ts). Only what the confirm page
     * shows; the full identity stays in the token. user.id is '' meanwhile.
     */
    pendingSignup?: { email: string; name: string | null }
    user: {
      id: string
    } & DefaultSession['user']
  }
}

declare module 'next-auth/jwt' {
  interface JWT {
    orgId?: number
    userId?: string
    onboarded?: boolean
    /** A verified sign-in with no account yet. See lib/auth/pending-signup.ts. */
    pendingSignup?: import('@/lib/auth/pending-signup').PendingSignup
  }
}
