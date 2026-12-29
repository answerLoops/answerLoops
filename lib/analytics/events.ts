import { BOOKING_URL } from '@/lib/site'

// Named actions worth counting on their own, so they can be used in funnels
// without depending on a button's wording or position.

export const TRACKED_EVENTS = [
  'start_trial_clicked',
  'login_clicked',
  'talk_to_us_clicked',
  'github_clicked',
  'demo_video_clicked',
  'newsletter_signup',
  'signed_up',
] as const

export type TrackedEvent = (typeof TRACKED_EVENTS)[number]

export const TRACK_EVENT = 'answerloops:track'

/** Reports a named action. Does nothing when analytics is off. */
export function track(name: TrackedEvent): void {
  window.dispatchEvent(new CustomEvent(TRACK_EVENT, { detail: name }))
}

// Booking a call leaves the site, so it is recognized by its address.
const BOOKING = new URL(BOOKING_URL)

/** The named action a click stands for, if any. */
export function eventForClick(target: EventTarget | null): TrackedEvent | null {
  if (!(target instanceof Element)) return null
  if (target.closest('video')) return 'demo_video_clicked'
  const link = target.closest('a[href]')
  if (!(link instanceof HTMLAnchorElement)) return null
  let url: URL
  try {
    url = new URL(link.href, window.location.href)
  } catch {
    return null
  }
  if (url.hostname === BOOKING.hostname && url.pathname === BOOKING.pathname) return 'talk_to_us_clicked'
  if (url.hostname === 'github.com') return 'github_clicked'
  if (url.pathname === '/start-trial' || url.searchParams.has('plan')) return 'start_trial_clicked'
  if (url.pathname === '/login') return 'login_clicked'
  return null
}
