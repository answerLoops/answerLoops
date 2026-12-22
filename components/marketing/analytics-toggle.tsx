'use client'
import { useEffect, useState } from 'react'
import { browserDeclines, hasOptedOut, optOutCookie } from '@/lib/analytics/opt-out'

type State = 'loading' | 'on' | 'off' | 'browser'

/** The on/off switch for website analytics, shown on the privacy page. */
export function AnalyticsToggle() {
  const [state, setState] = useState<State>('loading')

  useEffect(() => {
    if (browserDeclines(navigator)) setState('browser')
    else setState(hasOptedOut(document.cookie) ? 'off' : 'on')
  }, [])

  if (state === 'loading') return null
  if (state === 'browser') {
    return <p role="status">Analytics is off because your browser asks not to be tracked.</p>
  }

  const on = state === 'on'
  function toggle() {
    document.cookie = optOutCookie(on, window.location.hostname, window.location.protocol === 'https:')
    setState(hasOptedOut(document.cookie) ? 'off' : 'on')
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
