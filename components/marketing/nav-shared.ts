import { BOOKING_URL, MARKETING_URL } from '@/lib/site'

// Shared, component-free constants for the marketing header CTA, split out so
// the server `Nav` shell (chrome.tsx) and the client `NavCta` island
// (nav-cta.tsx) can both import them without a server/client import cycle.

export type NavState = 'anonymous' | 'no-plan' | 'active'

export function navState(loggedIn: boolean, hasAccess: boolean): NavState {
  if (!loggedIn) return 'anonymous'
  return hasAccess ? 'active' : 'no-plan'
}

// On the hosted deployment the app and the website are on different hosts, so
// these are full addresses there: a relative link to the other host makes
// Next's client-side navigation stall on a cross-origin redirect (see
// CHECKOUT_HREF below). Without NEXT_PUBLIC_APP_URL, everything is one site.
export const SIGNIN_HREF = process.env.NEXT_PUBLIC_APP_URL
  ? `${process.env.NEXT_PUBLIC_APP_URL}/login?mode=signin`
  : '/login'

export const START_HREF = process.env.NEXT_PUBLIC_APP_URL
  ? `${process.env.NEXT_PUBLIC_APP_URL}/start-trial`
  : '/start-trial'
// Booking link for "Talk to us" buttons. There is no local equivalent, so it
// is the same address in every environment.
export const TALK_TO_US_HREF = BOOKING_URL
export const PRICING_HREF = process.env.NEXT_PUBLIC_APP_URL ? `${MARKETING_URL}/pricing` : '/pricing'
export const DOCS_HREF = process.env.NEXT_PUBLIC_APP_URL ? `${MARKETING_URL}/docs/introduction` : '/docs'

// Keep the trial and sign-in labels consistent across desktop and mobile.
export const START_LABEL = 'Start trial'
export const SIGNIN_LABEL = 'Log in'

// A signed-in visitor with no plan is already past auth, so their journey
// resumes one step further along: straight to the combined plan-and-card page.
//
// Absolute on a deployment with a separate app host, like DASHBOARD_HREF below.
// /checkout is a platform page, so the marketing host answers a request for it
// with a cross-origin redirect to the app host. As a relative Link, Next's
// client-side navigation and prefetch follow that redirect with RSC headers,
// the browser blocks it with a failed CORS preflight, and the click stalls for
// seconds before the router falls back to a full page load. An absolute URL to
// another origin is a plain navigation with none of that.
export const CHECKOUT_HREF = process.env.NEXT_PUBLIC_APP_URL
  ? `${process.env.NEXT_PUBLIC_APP_URL}/checkout`
  : '/checkout'

// NEXT_PUBLIC_APP_URL is inlined at build time — correct here, since this is a
// client-readable value and cloud sets it before the build.
export const DASHBOARD_HREF = process.env.NEXT_PUBLIC_APP_URL
  ? `${process.env.NEXT_PUBLIC_APP_URL}/dashboard`
  : '/dashboard'

export const CTA_CLASS =
  'inline-flex min-h-10 items-center justify-center whitespace-nowrap rounded-lg bg-[#082e50] px-3 py-2 text-sm font-semibold text-white transition hover:bg-[#184566] sm:px-4'
// Outlined rather than a bare text link, so returning users find the way back
// in as quickly as new visitors find the trial.
export const SECONDARY_CTA_CLASS =
  'hidden min-h-10 items-center justify-center whitespace-nowrap rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 transition hover:border-[#082e50] hover:bg-slate-50 hover:text-[#082e50] sm:inline-flex'
