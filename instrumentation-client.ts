import { browserDeclines, hasOptedOut } from '@/lib/analytics/opt-out'
import { filterAnalyticsEvent } from '@/lib/analytics/web'

// Website analytics: page views and time on page for public pages, with no
// cookies or browser storage. Off unless NEXT_PUBLIC_POSTHOG_KEY is set when
// the app is built, so self-hosted installs send nothing.

const key = process.env.NEXT_PUBLIC_POSTHOG_KEY
const host = process.env.NEXT_PUBLIC_POSTHOG_HOST || 'https://us.i.posthog.com'
const declined = () => browserDeclines(navigator) || hasOptedOut(document.cookie)

if (key && !declined()) {
  import('posthog-js')
    .then(({ default: posthog }) => {
      posthog.init(key, {
        api_host: host,
        cookieless_mode: 'always',
        person_profiles: 'never',
        respect_dnt: true,
        capture_pageview: 'history_change',
        capture_pageleave: true,
        autocapture: false,
        capture_heatmaps: false,
        capture_dead_clicks: false,
        capture_exceptions: false,
        capture_performance: false,
        disable_session_recording: true,
        disable_surveys: true,
        disable_web_experiments: true,
        disable_external_dependency_loading: true,
        advanced_disable_flags: true,
        // Checked on every event, so the switch takes effect without a reload.
        before_send: (event) => (declined() ? null : filterAnalyticsEvent(event, window.location.origin)),
      })
    })
    .catch(() => {
      // Blocked or offline: the site works the same without analytics.
    })
}
