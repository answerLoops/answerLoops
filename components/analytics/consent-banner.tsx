'use client'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { useSyncExternalStore } from 'react'
import { readConsent, saveConsent, subscribeConsent } from '@/lib/analytics/consent'
import { browserDeclines, hasOptedOut } from '@/lib/analytics/opt-out'
import { isTrackedPath } from '@/lib/analytics/web'

// Asked only when there is no answer yet. A browser privacy signal or the
// analytics off switch already is an answer.
const needsAnswer = () =>
  !browserDeclines(navigator) && !hasOptedOut(document.cookie) && readConsent(document.cookie) === null

const serverSnapshot = () => false

const button = 'min-h-11 flex-1 rounded-full px-4 py-2 text-sm font-medium transition-colors'

/** The cookie question, bottom left on public pages. */
export function ConsentBanner({ privacyUrl }: { privacyUrl: string }) {
  const pathname = usePathname()
  const open = useSyncExternalStore(subscribeConsent, needsAnswer, serverSnapshot)

  if (!open || !isTrackedPath(pathname)) return null

  return (
    <section
      aria-labelledby="consent-title"
      className="ph-no-capture fixed bottom-4 left-4 z-[2147483000] w-[min(22rem,calc(100vw-2rem))] rounded-2xl border border-slate-200 bg-white p-5 text-slate-700 shadow-[0_20px_60px_-20px_rgba(15,23,42,0.35)]"
    >
      <h2 id="consent-title" className="text-sm font-semibold text-slate-950">
        Help us improve our site
      </h2>
      <p className="mt-2 text-sm leading-relaxed">
        We&rsquo;d like to use cookies to understand how visitors find us and which pages they visit, so we can make
        our site better.{' '}
        <Link href={privacyUrl} className="underline underline-offset-2 hover:text-blue-700">
          Privacy Policy
        </Link>
      </p>
      <div className="mt-4 flex gap-2">
        <button type="button" onClick={() => saveConsent('denied')} className={`${button} border border-slate-300 hover:bg-slate-50`}>
          Decline
        </button>
        <button type="button" onClick={() => saveConsent('granted')} className={`${button} bg-slate-950 text-white hover:bg-slate-800`}>
          Accept all
        </button>
      </div>
    </section>
  )
}
