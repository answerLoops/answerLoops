import type { Metadata } from 'next'
import Image from 'next/image'
import Link from 'next/link'
import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import { auth } from '@/auth'
import { parsePromoCode } from '@/lib/billing/promo'
import { LoginForm } from '@/components/auth/login-form'
import { configuredSignInProviders } from '@/lib/auth/providers'
import { Logo, LogoMark } from '@/components/logo'
import { ORDERED_PLANS, TRIAL_DAYS } from '@/lib/billing/plans'
import { SupportedChannels } from '@/components/marketing/supported-channels'
import { LoopBackdrop, SignInShowcase } from '@/components/auth/sign-in-showcase'
import { RETURNING_VISITOR_COOKIE, verifyReturningVisitor } from '@/lib/auth/returning-visitor'
import { HomeLogo } from '@/components/home-logo'

export const dynamic = 'force-dynamic'

// Sign-in is not a search result. It is reachable under many query strings
// (?code=…&callbackUrl=…&mode=…) that all render the same form, which Search
// Console reports as duplicates with no canonical. noindex keeps every
// variant out; robots.txt must keep allowing /login or the tag is never read.
export const metadata: Metadata = {
  robots: { index: false, follow: true },
}

const ERROR_MESSAGES: Record<string, string> = {
  OAuthSignin: 'Could not start sign-in. Try again.',
  OAuthCallback: 'Sign-in was cancelled or failed. Try again.',
  OAuthCreateAccount: 'Could not create account. Try again.',
  OAuthAccountNotLinked: 'This email is already linked to another account.',
  Callback: 'Sign-in callback failed. Try again.',
  AccessDenied:
    'We could not sign you in with this account. Try again or contact hello@answerloops.com for help.',
  EmailNotVerified:
    'Your account has not verified this email address yet. Verify it with your sign-in provider, then try again.',
  GoogleAccountExists:
    'An account with this email was created with Google. Please sign in with Google.',
  GitHubAccountExists:
    'An account with this email was created with GitHub. Please sign in with GitHub.',
  GitHubApiError:
    'GitHub could not be reached to verify your account. Try again later.',
  Default: 'Something went wrong. Try again.',
}

interface Props {
  searchParams: Promise<{
    error?: string
    callbackUrl?: string
    code?: string
    signedOut?: string
    new?: string
  }>
}

export default async function LoginPage({ searchParams }: Props) {
  const { error, code, callbackUrl, signedOut, new: wantsTrial } = await searchParams
  const promoCode = parsePromoCode(code)

  if (await auth()) {
    // Already signed in. Nothing to buy: a new account is mid-trial and the
    // dashboard takes it from here, and the access gate sends an account whose
    // trial is over to checkout. Only a promotion code has somewhere to go.
    const codeParam = promoCode ? `code=${encodeURIComponent(promoCode)}` : ''
    const resume = codeParam ? `/checkout?${codeParam}` : '/dashboard'
    redirect(resume)
  }
  const providers = configuredSignInProviders()
  const requiredProvider = error === 'GoogleAccountExists'
    ? 'google'
    : error === 'GitHubAccountExists' ? 'github' : null
  const errorMessage = requiredProvider && !providers.some(({ id }) => id === requiredProvider)
    ? 'Your account uses a sign-in method that is not available on this deployment. Contact your deployment administrator for help.'
    : error ? ERROR_MESSAGES[error] ?? ERROR_MESSAGES.Default : null
  // Set by the dashboard's idle timer (components/auth/idle-sign-out.tsx).
  const idleSignOut = !errorMessage && signedOut === 'idle'

  // A browser that has signed in here before gets a plain sign-in screen
  // instead of the trial pitch: someone whose session expired has an account
  // already. The pitch still shows when they ask for it (?new=1, linked from
  // the sign-in screen for a shared computer) or arrive on a promotion link.
  const returning =
    wantsTrial !== '1' &&
    !promoCode &&
    (await verifyReturningVisitor(
      (await cookies()).get(RETURNING_VISITOR_COOKIE)?.value,
      process.env.AUTH_SECRET
    ))

  if (returning) {
    const trialParams = new URLSearchParams({ new: '1' })
    if (callbackUrl) trialParams.set('callbackUrl', callbackUrl)
    return (
      <ReturningSignIn
        errorMessage={errorMessage}
        idleSignOut={idleSignOut}
        providers={providers}
        trialHref={`/login?${trialParams.toString()}`}
      />
    )
  }
  const startingPrice = ORDERED_PLANS[0].priceMonthly / 100

  return (
    <div className="flex min-h-screen flex-col bg-[#f5f5f3]">
      <header className="mx-auto flex w-full max-w-6xl items-center px-5 py-3 sm:px-8">
        <HomeLogo>
          <Logo width={76} />
        </HomeLogo>
      </header>

      <div className="mx-auto flex w-full max-w-6xl flex-1 flex-col justify-center px-5 pb-8 sm:px-8">
        <div>
          <h1 className="text-3xl font-semibold leading-[1.1] tracking-[-0.03em] text-slate-950 sm:text-4xl">
            Power up your community with everything it takes to scale.
          </h1>
          <p className="mt-3 text-base leading-relaxed text-slate-600">
            {`Try every feature free for ${TRIAL_DAYS} days. No card, no obligation.`}
          </p>
        </div>

        {/* Both cards share a row and stretch to the same height, so their top
            and bottom edges line up. */}
        <div className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] lg:items-stretch lg:gap-10">
          <section
            aria-label="What you get with answerLoops"
            className="flex flex-col overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-[0_20px_60px_-30px_rgba(15,23,42,0.25)]"
          >
            <div className="flex items-center gap-4 border-b border-slate-100 px-6 py-5">
              <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl border border-slate-200 bg-white shadow-sm">
                <LogoMark size={30} />
              </span>
              <div className="min-w-0">
                <p className="text-sm font-semibold text-slate-950">
                  Try answerLoops, every feature included
                </p>
                <p className="text-sm text-slate-500">{TRIAL_DAYS} days free</p>
              </div>
              <p className="ml-auto text-right">
                <span className="block text-2xl font-semibold tracking-tight text-slate-950">$0.00</span>
                <span className="block text-xs text-slate-500">due today</span>
              </p>
            </div>

            <ul className="flex-1 space-y-3 px-6 py-5 text-sm text-slate-700">
              {[
                'One AI drafts, a second checks every reply against your docs',
                'Every channel your community uses, in one place',
                'A knowledge base that builds itself from your docs',
                'MCP server and REST API for your own agents',
                'Included AI usage, or bring your own key with no markup',
              ].map((item) => (
                <li key={item} className="flex items-start gap-3">
                  <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-emerald-100 text-[0.5625rem] text-emerald-700">
                    ✓
                  </span>
                  {item}
                </li>
              ))}
            </ul>

            <div className="border-t border-slate-100 bg-slate-50/70 px-6 py-4">
              <SupportedChannels variant="compact" />
            </div>

            <p className="border-t border-slate-100 px-6 py-4 text-xs leading-relaxed text-slate-500">
              When the {TRIAL_DAYS} days end, you choose whether to continue, from ${startingPrice}/month.
              Nothing is charged unless you add a card.
            </p>
          </section>

          {/* First on a phone, so the sign-in button is on screen without scrolling past the summary. */}
          <main className="order-first flex flex-col justify-center rounded-3xl lg:order-none border border-slate-200 bg-white px-6 py-8 shadow-[0_20px_60px_-30px_rgba(15,23,42,0.25)] sm:px-8 sm:py-10">
            <h2 className="text-2xl font-semibold tracking-tight text-slate-950">
              Get started or sign in
            </h2>
            <p className="mt-1.5 text-sm text-slate-500">
              {`New here? You'll confirm before an account is created, and your ${TRIAL_DAYS}-day free trial starts with no card required. Already have an account? You'll go straight back in.`}
            </p>

            {idleSignOut && (
              <div
                role="status"
                className="mt-5 rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-700"
              >
                You were signed out after a period of inactivity. Sign in again to continue.
              </div>
            )}

            {errorMessage && (
              <div
                role="alert"
                className="mt-5 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700"
              >
                {errorMessage}
              </div>
            )}

            <div className="mt-6">
              <LoginForm providers={providers} />
            </div>

            <p className="mt-5 text-xs leading-relaxed text-slate-500">
              New accounts are created only after you confirm and accept our Terms of Service and Privacy Policy on the next step.
            </p>
          </main>
        </div>
      </div>
    </div>
  )
}

interface ReturningSignInProps {
  errorMessage: string | null
  idleSignOut: boolean
  providers: ReturnType<typeof configuredSignInProviders>
  trialHref: string
}

/**
 * The sign-in screen for a browser that has been signed in before. Brand and
 * one action, nothing to sell: the person already has an account.
 */
function ReturningSignIn({ errorMessage, idleSignOut, providers, trialHref }: ReturningSignInProps) {
  return (
    // Split screen: sign-in on plain white on the left, and a logo-navy panel
    // on the right with the teal loop line-art and every channel. The panel
    // drops away below lg so a phone gets the sign-in alone.
    <div className="flex min-h-screen bg-white">
      <div className="flex flex-1 flex-col px-5 py-8 sm:px-8 lg:w-1/2 lg:flex-none">
        <header className="flex justify-center">
          {/* At least 44px tall, so the logo is easy to tap. */}
          <HomeLogo className="inline-flex min-h-11 items-center">
            <Image
              src="/checkout-logo.png"
              alt="answerLoops"
              width={220}
              height={52}
              priority
              className="h-auto w-[180px] sm:w-[200px]"
            />
          </HomeLogo>
        </header>

        <main className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center py-12 text-center">
          <h1 className="text-3xl font-semibold tracking-tight text-slate-950 sm:text-4xl">
            Welcome back
          </h1>
          <p className="mt-3 text-base text-slate-500">
            Sign in to pick up where you left off.
          </p>

          {idleSignOut && (
            <div
              role="status"
              className="mt-6 rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 text-left text-sm text-slate-700"
            >
              You were signed out after a period of inactivity. Sign in again to continue.
            </div>
          )}

          {errorMessage && (
            <div
              role="alert"
              className="mt-6 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-left text-sm text-red-700"
            >
              {errorMessage}
            </div>
          )}

          <div className="mt-10">
            <LoginForm providers={providers} />
          </div>

          <p className="mt-8 text-sm text-slate-500">
            New to answerLoops?{' '}
            <Link
              href={trialHref}
              className="inline-flex min-h-11 items-center font-medium text-slate-900 underline underline-offset-2 hover:text-slate-700"
            >
              Start a free trial
            </Link>
          </p>
        </main>

        {/* Each link at least 44px tall, so they are easy to tap apart on a phone. */}
        <footer className="flex flex-wrap justify-center gap-x-6 text-sm text-slate-500">
          <Link href="/terms" className="inline-flex min-h-11 items-center hover:text-slate-800">Terms of Service</Link>
          <Link href="/privacy" className="inline-flex min-h-11 items-center hover:text-slate-800">Privacy Policy</Link>
          <Link href="/docs" className="inline-flex min-h-11 items-center hover:text-slate-800">Docs</Link>
        </footer>
      </div>

      <div className="hidden p-4 lg:flex lg:w-1/2">
        <div className="relative flex w-full items-center justify-center overflow-hidden rounded-3xl bg-logo-navy px-12 py-16">
          <LoopBackdrop />
          <div className="relative">
            <SignInShowcase />
          </div>
        </div>
      </div>
    </div>
  )
}
