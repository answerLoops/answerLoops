import { eventForClick, track, TRACK_EVENT, type TrackedAction } from '@/lib/analytics/events'
import { browserDeclines, hasOptedOut } from '@/lib/analytics/opt-out'
import { cookiesAllowed, subscribeConsent } from '@/lib/analytics/consent'
import { filterAnalyticsEvent } from '@/lib/analytics/web'

// Website analytics for public pages: page views, time on page, clicks,
// scrolling, load speed and browser errors. Until a visitor accepts the banner
// nothing is stored in their browser. Accepting adds cookies, which connect one
// visit to the next. The screen is never recorded.
// Off unless NEXT_PUBLIC_POSTHOG_KEY is set when the app is built, so
// self-hosted installs send nothing.

const key = process.env.NEXT_PUBLIC_POSTHOG_KEY
const host = process.env.NEXT_PUBLIC_POSTHOG_HOST || 'https://us.i.posthog.com'
const declined = () => browserDeclines(navigator) || hasOptedOut(document.cookie)

async function start(projectKey: string, pending: TrackedAction[]) {
  // These parts are bundled with the app rather than fetched from PostHog, so
  // the content security policy does not have to allow remote scripts.
  const [{ default: posthog }] = await Promise.all([
    import('posthog-js'),
    import('posthog-js/dist/web-vitals'),
    import('posthog-js/dist/dead-clicks-autocapture'),
    import('posthog-js/dist/exception-autocapture'),
  ])

  posthog.init(projectKey, {
    api_host: host,
    // Counts without cookies until opt_in_capturing() is called.
    cookieless_mode: 'on_reject',
    opt_out_capturing_by_default: true,
    opt_out_capturing_persistence_type: 'cookie',
    person_profiles: 'never',
    respect_dnt: true,
    capture_pageview: 'history_change',
    capture_pageleave: true,
    autocapture: true,
    capture_heatmaps: true,
    capture_dead_clicks: true,
    capture_exceptions: true,
    // Without attribution, so the bundled script above is the one it asks for.
    capture_performance: { web_vitals: true, web_vitals_attribution: false, network_timing: false },
    disable_session_recording: true,
    disable_surveys: true,
    disable_web_experiments: true,
    disable_external_dependency_loading: true,
    advanced_disable_flags: true,
    // Checked on every event, so the switch takes effect without a reload.
    before_send: (event) => (declined() ? null : filterAnalyticsEvent(event, window.location.origin)),
  })

  function applyConsent() {
    if (cookiesAllowed(document.cookie, navigator)) {
      if (posthog.get_explicit_consent_status() !== 'granted') posthog.opt_in_capturing({ captureEventName: false })
    } else if (posthog.get_explicit_consent_status() === 'granted') {
      // Withdrawn: delete what was stored and go back to counting without cookies.
      posthog.opt_out_capturing()
      posthog.clear_opt_in_out_capturing()
    }
  }
  applyConsent()
  subscribeConsent(applyConsent)

  const send = (action: TrackedAction) => {
    const name = typeof action === 'string' ? action : action.name
    const properties = typeof action === 'string' ? undefined : {
      ...action.properties,
      ...(cookiesAllowed(document.cookie, navigator) && action.consentedProperties),
    }
    posthog.capture(name, properties, { send_instantly: true })
  }
  pending.splice(0).forEach(send)
  window.addEventListener(TRACK_EVENT, (e) => send((e as CustomEvent<TrackedAction>).detail))
  document.addEventListener(
    'click',
    (e) => {
      const name = eventForClick(e.target)
      if (name) track(name)
    },
    { capture: true },
  )
}

if (key && !declined()) {
  // A page can report an action before the library has loaded. Hold those.
  const pending: TrackedAction[] = []
  const hold = (e: Event) => pending.push((e as CustomEvent<TrackedAction>).detail)
  window.addEventListener(TRACK_EVENT, hold)
  start(key, pending).then(() => window.removeEventListener(TRACK_EVENT, hold)).catch(() => {
    // Blocked or offline: the site works the same without analytics.
  })
}
