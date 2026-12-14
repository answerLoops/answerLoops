import type { ReactNode } from 'react'
import { START_HREF } from '@/components/marketing/nav-shared'
import { TRIAL_CTA_NOTE } from '@/lib/marketing/plan-summary'

/**
 * A "Start your free trial" panel for docs pages, used in MDX as
 * <TrialCta title="…">optional supporting line</TrialCta>.
 *
 * The marketing site's TrialCta depends on stylesheets the docs do not load,
 * so this one uses the docs theme tokens, which also cover dark mode. The button goes to the same
 * trial entry point as the docs header, and the note under it is read from
 * the plan table, so the trial length and price stay current.
 */
export function TrialCta({
  title = 'Start your free trial',
  children,
}: {
  title?: string
  children?: ReactNode
}): ReactNode {
  return (
    <aside
      aria-label={title}
      className="not-prose my-8 flex flex-col gap-4 rounded-2xl border border-fd-border bg-fd-accent p-6 sm:flex-row sm:items-center sm:justify-between"
    >
      <div className="min-w-0">
        <p className="text-lg font-semibold text-fd-foreground">{title}</p>
        {children ? <div className="mt-1 text-sm text-fd-muted-foreground">{children}</div> : null}
      </div>
      <div className="flex shrink-0 flex-col items-start gap-2 sm:items-end">
        <a
          href={START_HREF}
          className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-fd-primary px-5 py-2.5 text-sm font-semibold text-fd-primary-foreground transition-opacity hover:opacity-90"
        >
          Start your free trial
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.25" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M5 12h14" />
            <path d="m12 5 7 7-7 7" />
          </svg>
        </a>
        <p className="text-xs text-fd-muted-foreground sm:text-right">{TRIAL_CTA_NOTE}</p>
      </div>
    </aside>
  )
}
