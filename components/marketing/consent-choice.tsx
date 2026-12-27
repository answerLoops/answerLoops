'use client'
import { useSyncExternalStore } from 'react'
import { readConsent, saveConsent, subscribeConsent } from '@/lib/analytics/consent'

const read = () => readConsent(document.cookie) ?? 'none'
const serverRead = () => 'loading' as const

/** The banner's question again, shown on the privacy page so it can be changed. */
export function ConsentChoice() {
  const choice = useSyncExternalStore(subscribeConsent, read, serverRead)
  if (choice === 'loading') return null

  const granted = choice === 'granted'
  return (
    <div className="flex flex-wrap items-center gap-3">
      <span role="status">
        {granted ? 'You accepted analytics cookies.' : 'Analytics cookies are not in use.'}
      </span>
      <button
        type="button"
        onClick={() => saveConsent(granted ? 'denied' : 'granted')}
        className="min-h-11 rounded-full border border-slate-300 px-4 py-2 text-sm font-medium hover:bg-slate-50"
      >
        {granted ? 'Withdraw' : 'Accept'}
      </button>
    </div>
  )
}
