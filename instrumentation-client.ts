import { eventForClick, track, TRACK_EVENT } from '@/lib/analytics/events'
import { browserDeclines, hasOptedOut } from '@/lib/analytics/opt-out'
import { filterAnalyticsEvent } from '@/lib/analytics/web'

// Website analytics for public pages: page views, time on page, clicks,
// scrolling, load speed and browser errors, with no cookies or browser storage.
// Off unless NEXT_PUBLIC_POSTHOG_KEY is set when the app is built, so
// self-hosted installs send nothing.
//
// Session replay is not set up: PostHog does not run it in cookieless mode.

const key = process.env.NEXT_PUBLIC_POSTHOG_KEY
const host = process.env.NEXT_PUBLIC_POSTHOG_HOST || 'https://us.i.posthog.com'
const declined = () => browserDeclines(navigator) || hasOptedOut(document.cookie)

async function start(projectKey: string) {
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
    cookieless_mode: 'always',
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

  window.addEventListener(TRACK_EVENT, (e) => posthog.capture((e as CustomEvent<string>).detail))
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
  start(key).catch(() => {
    // Blocked or offline: the site works the same without analytics.
  })
}
