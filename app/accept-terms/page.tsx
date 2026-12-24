import type { Metadata } from 'next'
import type { ReactNode } from 'react'
import { redirect } from 'next/navigation'
import { eq } from 'drizzle-orm'
import { auth } from '@/auth'
import { Logo } from '@/components/logo'
import { AcceptTermsForm } from '@/components/auth/accept-terms-form'
import { cancelSignup } from '@/lib/actions/terms'
import { getDb } from '@/lib/db/drizzle'
import { users } from '@/lib/db/schema'
import { safeNextPath } from '@/lib/auth/next-path'
import { TRIAL_DAYS, getDeploymentMode } from '@/lib/billing/plans'
import { TRIAL_PRICE_AFTER } from '@/lib/marketing/plan-summary'
import { MARKETING_URL, marketingSiteEnabled } from '@/lib/site'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Finish signing up — answerLoops',
  robots: { index: false, follow: false },
}

/**
 * The step right after signing in for anyone without a recorded acceptance of
 * the terms, and where a new person's account is created.
 *
 * Someone whose sign-in identity has no account yet arrives with a pending
 * sign-up (lib/auth/pending-signup.ts): nothing has been written for them. The
 * page says plainly that there is no account for the address they used, so
 * picking the wrong account in the provider's chooser is noticed here, and
 * offers a one-click way back out that leaves nothing behind. Their account is
 * created only when they submit the form.
 *
 * An existing account that has not accepted the terms yet only accepts them.
 */
export default async function AcceptTermsPage({
  searchParams,
}: {
  searchParams: Promise<{ callbackUrl?: string }>
}) {
  const session = await auth()
  const { callbackUrl } = await searchParams
  if (!session?.user) redirect('/login')

  // Self-hosted installs have no trial to start.
  const startsTrial = getDeploymentMode() === 'cloud'
  const legalBaseUrl = marketingSiteEnabled() ? MARKETING_URL : ''

  if (session.pendingSignup) {
    return (
      <ConfirmSignup
        email={session.pendingSignup.email}
        callbackUrl={callbackUrl}
        legalBaseUrl={legalBaseUrl}
        startsTrial={startsTrial}
      />
    )
  }

  const [user] = await getDb()
    .select({ termsAcceptedAt: users.termsAcceptedAt })
    .from(users)
    .where(eq(users.id, Number(session.user.id)))
    .limit(1)
  if (user?.termsAcceptedAt) redirect(safeNextPath(callbackUrl))

  return (
    <Card>
      <h1 className="text-center text-2xl font-semibold tracking-tight text-slate-950">
        {startsTrial ? 'One last step' : 'Before you continue'}
      </h1>
      <p className="mt-2 text-center text-sm text-slate-500">
        {startsTrial
          ? `Accept our terms and your ${TRIAL_DAYS}-day free trial starts straight away, with every feature and no card. ${TRIAL_PRICE_AFTER} Continue only if you choose.`
          : 'Please accept our terms to continue.'}
      </p>
      <div className="mt-7">
        <AcceptTermsForm callbackUrl={callbackUrl} legalBaseUrl={legalBaseUrl} startsTrial={startsTrial} />
      </div>
      <p className="mt-6 break-all text-center text-xs text-slate-400">
        Signed in as {session.user.email}.{' '}
        <a href="/api/auth/signout" className="inline-flex min-h-11 items-center underline underline-offset-2 hover:text-slate-600">
          Not you?
        </a>
      </p>
    </Card>
  )
}

function ConfirmSignup({
  email,
  callbackUrl,
  legalBaseUrl,
  startsTrial,
}: {
  email: string
  callbackUrl?: string
  legalBaseUrl: string
  startsTrial: boolean
}) {
  return (
    <Card>
      <h1 className="text-center text-2xl font-semibold tracking-tight text-slate-950">
        Create your answerLoops account?
      </h1>
      <p className="mt-2 text-center text-sm text-slate-500">There&rsquo;s no answerLoops account for</p>
      <p className="mt-1 break-all text-center text-sm font-semibold text-slate-950">{email}</p>
      <p className="mt-2 text-center text-sm text-slate-500">
        {startsTrial
          ? `Create one now and your ${TRIAL_DAYS}-day free trial starts straight away, with every feature and no card. ${TRIAL_PRICE_AFTER} Continue only if you choose.`
          : 'Create one now to continue.'}
      </p>
      <div className="mt-7">
        <AcceptTermsForm callbackUrl={callbackUrl} legalBaseUrl={legalBaseUrl} startsTrial={startsTrial} createsAccount />
      </div>
      <form action={cancelSignup} className="mt-3">
        <button
          type="submit"
          className="min-h-11 w-full rounded-full border border-slate-200 px-4 py-3 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50"
        >
          Use a different account
        </button>
      </form>
      <p className="mt-4 text-center text-xs text-slate-400">
        Nothing is created unless you choose to create an account.
      </p>
    </Card>
  )
}

function Card({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-[#f5f5f3] px-4 py-10">
      <div className="w-full max-w-md rounded-3xl border border-slate-200 bg-white px-6 py-8 shadow-[0_20px_60px_-30px_rgba(15,23,42,0.25)] sm:px-8 sm:py-10">
        <div className="mb-6 flex justify-center">
          <Logo width={110} />
        </div>
        {children}
      </div>
    </div>
  )
}
