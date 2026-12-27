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

// The hosted site's buttons go through short links, so their addresses say
// nothing about where they lead. A unit test keeps these matching the links.
const SHORT_LINKS: Record<string, TrackedEvent> = {
  'dub.sh/start-a-trial': 'start_trial_clicked',
  'dub.sh/sign-in-button': 'login_clicked',
  'dub.sh/talk-to-us': 'talk_to_us_clicked',
  'dub.sh/github-community': 'github_clicked',
  'git.new/answerloops-github': 'github_clicked',
}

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
  const shortLink = SHORT_LINKS[`${url.hostname}${url.pathname}`]
  if (shortLink) return shortLink
  if (url.hostname === 'github.com') return 'github_clicked'
  if (url.pathname === '/start-trial' || url.searchParams.has('plan')) return 'start_trial_clicked'
  if (url.pathname === '/login') return 'login_clicked'
  return null
}
