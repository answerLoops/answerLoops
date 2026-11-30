'use client'

import { Children, isValidElement, useEffect, useRef, useSyncExternalStore, type ReactElement, type ReactNode } from 'react'
import { Screenshot } from './screenshot'

/**
 * A setup guide that can be followed one step at a time (#482).
 *
 * The page always has the complete steps: they render as the usual numbered
 * steps (the same `fd-steps` look as Fumadocs' Steps), so without JavaScript,
 * for search and when printed, nothing changes. With JavaScript a "Guided
 * setup" button switches to a guided view that shows one step at a time with
 * Back and Next and how far along the reader is. It is an enhancement over
 * the steps that are already there, not a second copy of them.
 *
 * Each step has its own address, `#<id>-step-<n>`. Opening the page at one
 * starts the guided view at that step, and moving through the steps keeps the
 * address current, so a step can be linked to. Without JavaScript the same
 * address scrolls to the step.
 *
 *   <SetupTour id="widget-setup" label="Set up the chat widget">
 *     <TourStep title="Allow your domain">…</TourStep>
 *     <TourStep title="Copy the embed snippet" shot="settings-widget">…</TourStep>
 *   </SetupTour>
 */

interface TourStepProps {
  /** Short name of the step, used for the progress line and read out on a step change. */
  title: string
  /** Optional screenshot id (lib/docs/shots.generated.json), shown above the step's text. */
  shot?: string
  children?: ReactNode
}

/** One step of a SetupTour. Renders nothing on its own: SetupTour lays its steps out. */
export function TourStep(_props: TourStepProps): ReactElement | null {
  return null
}

/** The step number (from 0) an address points at, or null when it is not one of this tour's steps. */
export function stepFromHash(hash: string, id: string, count: number): number | null {
  const match = new RegExp(`^#${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-step-(\\d+)$`).exec(hash)
  if (!match) return null
  const n = Number(match[1])
  return n >= 1 && n <= count ? n - 1 : null
}

const buttonBase =
  'inline-flex min-h-11 items-center justify-center rounded-md px-4 text-sm font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-fd-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50 sm:min-h-9'
const primary = `${buttonBase} bg-fd-primary text-fd-primary-foreground hover:bg-fd-primary/90`
const secondary = `${buttonBase} border border-fd-border bg-fd-background text-fd-foreground hover:bg-fd-accent`

// The address is the one record of where the reader is. replaceState does not
// fire hashchange, so a move made here tells the open tours itself.
const TOUR_MOVED = 'setup-tour:moved'
function subscribeToAddress(onChange: () => void) {
  window.addEventListener('hashchange', onChange)
  window.addEventListener(TOUR_MOVED, onChange)
  return () => {
    window.removeEventListener('hashchange', onChange)
    window.removeEventListener(TOUR_MOVED, onChange)
  }
}
function setAddress(url: string) {
  window.history.replaceState(null, '', url)
  window.dispatchEvent(new Event(TOUR_MOVED))
}
const noSubscription = () => () => {}

export function SetupTour({ id, label, children }: { id: string; label: string; children: ReactNode }) {
  const steps = Children.toArray(children).filter(
    (child): child is ReactElement<TourStepProps> =>
      isValidElement<TourStepProps>(child) && typeof child.props.title === 'string'
  )
  const count = steps.length
  // False on the server and until hydration: no guided button without JavaScript.
  const interactive = useSyncExternalStore(noSubscription, () => true, () => false)
  // The step the address points at, or null for the full list. On the server
  // there is no address, so the page always starts as the full list.
  const index = useSyncExternalStore(
    subscribeToAddress,
    () => stepFromHash(window.location.hash, id, count),
    () => null
  )
  const guided = index !== null
  const currentRef = useRef<HTMLDivElement>(null)
  const startRef = useRef<HTMLButtonElement>(null)
  // Where focus goes after the reader's own move; nothing moves it on page load.
  const pendingFocus = useRef<'step' | 'start' | null>(null)

  useEffect(() => {
    const target = pendingFocus.current
    if (!target) return
    pendingFocus.current = null
    if (target === 'step') currentRef.current?.focus()
    else startRef.current?.focus()
  }, [index])

  function go(n: number) {
    pendingFocus.current = 'step'
    setAddress(`#${id}-step-${n + 1}`)
  }

  function showAll() {
    pendingFocus.current = 'start'
    setAddress(window.location.pathname + window.location.search)
  }

  if (count === 0) return null
  const first = index === 0
  const last = index === count - 1

  return (
    <div data-testid="setup-tour" data-guided={guided ? 'true' : undefined}>
      {interactive && !guided && (
        <div className="mb-4 print:hidden">
          <button ref={startRef} type="button" className={secondary} onClick={() => go(0)}>
            Guided setup
          </button>
        </div>
      )}

      {guided && (
        <div className="mb-4 space-y-2 print:hidden" aria-label={label} role="group">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm font-medium text-fd-foreground" data-testid="setup-tour-progress">
              Step {index + 1} of {count}
            </p>
            <button
              type="button"
              onClick={showAll}
              className="inline-flex min-h-11 items-center rounded-md px-2 text-sm text-fd-muted-foreground underline-offset-2 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-fd-ring sm:min-h-9"
            >
              Show all steps
            </button>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-fd-muted" aria-hidden="true">
            <div className="h-full rounded-full bg-fd-primary transition-[width]" style={{ width: `${((index + 1) / count) * 100}%` }} />
          </div>
        </div>
      )}

      {/* One list of every step. In the guided view only the current one shows on
          screen; all of them still print. Hidden steps do not advance the step
          counter, so it starts at the current step's number. Each step clears the
          sticky header when scrolled to. */}
      <div className="fd-steps" style={guided ? { counterReset: `step ${index}` } : undefined}>
        {steps.map((step, i) => {
          const current = guided && i === index
          return (
            <div
              key={i}
              id={`${id}-step-${i + 1}`}
              className={`fd-step scroll-mt-24 ${guided && !current ? 'hidden print:block' : ''} ${
                current ? 'rounded-md focus:outline-none focus-visible:ring-2 focus-visible:ring-fd-ring focus-visible:ring-offset-4' : ''
              }`}
              ref={current ? currentRef : undefined}
              // The current step takes focus after Back or Next, and is read out
              // with where the reader is: "Step 2 of 4: Copy the embed snippet".
              tabIndex={current ? -1 : undefined}
              role={current ? 'group' : undefined}
              aria-label={current ? `Step ${i + 1} of ${count}: ${step.props.title}` : undefined}
              aria-current={current ? 'step' : undefined}
              data-testid="setup-tour-step"
            >
              {step.props.shot && <Screenshot shot={step.props.shot} />}
              {step.props.children}
            </div>
          )
        })}
      </div>

      {guided && (
        <div className="mt-4 flex flex-wrap gap-2 print:hidden">
          <button type="button" className={secondary} onClick={() => go(index - 1)} disabled={first}>
            Back
          </button>
          {last ? (
            <button type="button" className={primary} onClick={showAll}>
              Done
            </button>
          ) : (
            <button type="button" className={primary} onClick={() => go(index + 1)}>
              Next
            </button>
          )}
        </div>
      )}
    </div>
  )
}
