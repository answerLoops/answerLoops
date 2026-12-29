'use client'
import { useSyncExternalStore } from 'react'
import { CONSENT_CHANGE, logConsent, readConsent } from '@/lib/analytics/consent'
import { browserDeclines, hasOptedOut, optOutCookie } from '@/lib/analytics/opt-out'

type State = 'loading' | 'on' | 'off' | 'browser'

// The choice lives in the browser (a cookie and the privacy signals), so the
// component reads it as an outside store. The server renders nothing.
const listeners = new Set<() => void>()

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function readState(): State {
  if (browserDeclines(navigator)) return 'browser'
  return hasOptedOut(document.cookie) ? 'off' : 'on'
}

const serverState = (): State => 'loading'

/** The on/off switch for website analytics, shown on the privacy page. */
export function AnalyticsToggle() {
  const state = useSyncExternalStore(subscribe, readState, serverState)

  if (state === 'loading') return null
  if (state === 'browser') {
    return <p role="status">Analytics is off because your browser asks not to be tracked.</p>
  }

  const on = state === 'on'
  function toggle() {
    document.cookie = optOutCookie(on, window.location.hostname, window.location.protocol === 'https:')
    // For someone who had accepted, the switch withdraws or restores that.
    if (readConsent(document.cookie) === 'granted') logConsent(on ? 'withdrawn' : 'accepted')
    listeners.forEach((listener) => listener())
    window.dispatchEvent(new Event(CONSENT_CHANGE))
  }

  return (
    <div className="flex items-center gap-3">
      <button
        type="button"
        role="switch"
        aria-checked={on}
        aria-label="Website analytics"
        onClick={toggle}
        className={`relative h-6 w-11 shrink-0 rounded-full transition-colors ${on ? 'bg-emerald-600' : 'bg-slate-300'}`}
      >
        <span
          aria-hidden="true"
          className={`absolute top-0.5 left-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform ${on ? 'translate-x-5' : ''}`}
        />
      </button>
      <span role="status">{on ? 'Analytics is on for this browser.' : 'Analytics is off for this browser.'}</span>
    </div>
  )
}
