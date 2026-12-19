'use client'

import { createContext, useContext, useEffect, useId, useRef, useState } from 'react'
import {
  safeContactHref,
  safeHttpsUrl,
  type CalloutData,
  type ChoicesData,
  type CodeSnippetData,
  type ComparisonData,
  type ContactData,
  type FollowUpsData,
  type LinkCardData,
  type ChecklistData,
  type KeyFactsData,
  type SourceLinksData,
  type StepsData,
  type TableData,
  type TimelineData,
} from '@/lib/widget/genui'
import { copyPlainText } from '@/lib/widget/reply-plain-text'
import { COPY_CONFIRM_MS } from './copy-reply'

/**
 * Prebuilt rich cards for the widget assistant.
 *
 * Each card is a plain presentational component fed already-validated data
 * (see lib/widget/genui.ts). Nothing here interprets model output as markup:
 * text goes in as React text nodes, and the only hrefs are ones rebuilt through
 * safeHttpsUrl / safeContactHref at render time, so even a payload that slipped
 * past the server guard can't produce a javascript: or credentialed link.
 */

interface WidgetActions {
  /** Sends `text` as the visitor's next message. */
  send: (text: string) => void
  /** False while a reply is streaming, so a tap can't interleave two runs. */
  canReply: boolean
  /** The follow-up suggestions that may be pressed now (see lib/widget/follow-up-thread.ts), or null. */
  activeFollowUpId: string | null
}

const WidgetActionsContext = createContext<WidgetActions>({ send: () => {}, canReply: false, activeFollowUpId: null })
export const WidgetActionsProvider = WidgetActionsContext.Provider

export const cardBase = 'w-full max-w-[88%] rounded-2xl rounded-bl-sm border border-gray-100 bg-white shadow-sm'

export function CardSkeleton() {
  return (
    <div className={`${cardBase} space-y-2 p-3`} aria-hidden="true">
      <div className="h-2.5 w-1/3 animate-pulse rounded bg-gray-100 motion-reduce:animate-none" />
      <div className="h-2 w-full animate-pulse rounded bg-gray-100 motion-reduce:animate-none" />
      <div className="h-2 w-4/5 animate-pulse rounded bg-gray-100 motion-reduce:animate-none" />
    </div>
  )
}

/**
 * Things to have in place before starting, in any order. The visitor can tick
 * items off as they go. The ticks are only for them while the card is on
 * screen: they live in this component's state, so nothing is saved, sent to
 * the workspace or kept after a reload.
 *
 * Each item is a real checkbox, so the keyboard (Tab, then Space) and screen
 * readers ("checked", "not checked") work without anything extra. The whole
 * row is the tap target, at least 44px tall, and the box takes the brand color.
 */
export function ChecklistCard({ data }: { data: ChecklistData }) {
  const [ticked, setTicked] = useState<ReadonlySet<number>>(() => new Set())
  const baseId = useId()

  function toggle(index: number) {
    setTicked((current) => {
      const next = new Set(current)
      if (next.has(index)) next.delete(index)
      else next.add(index)
      return next
    })
  }

  return (
    <section className={`${cardBase} p-3`} aria-label={data.title}>
      <h3 className="mb-1.5 break-words text-xs font-semibold text-gray-900">{data.title}</h3>
      <ul className="space-y-0.5">
        {data.items.map((item, i) => {
          const id = `${baseId}-item-${i}`
          const checked = ticked.has(i)
          return (
            <li key={i}>
              <label
                htmlFor={id}
                className="flex min-h-11 cursor-pointer items-start gap-2.5 rounded-lg px-1 py-2 hover:bg-brand-50/60 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-brand-focus has-[:focus-visible]:ring-offset-1"
              >
                <input
                  id={id}
                  type="checkbox"
                  checked={checked}
                  onChange={() => toggle(i)}
                  className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer rounded accent-brand-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-focus focus-visible:ring-offset-2"
                />
                <span className={`min-w-0 flex-1 break-words text-xs leading-5 ${checked ? 'text-gray-500' : 'text-gray-900'}`}>
                  {item}
                </span>
              </label>
            </li>
          )
        })}
      </ul>
    </section>
  )
}

/**
 * Two to four important numbers, each shown large in the brand color with a
 * short label under it. It is a description list, so a screen reader hears
 * each label with its value ("Response time, 24 hours"), while the value is
 * drawn first to stand out.
 *
 * On a touch screen the facts stack, one under another. With a mouse or
 * trackpad they sit side by side: two or three share one row, and four sit two
 * by two. A fact is never narrower than its longest word, so a value like
 * "100 requests per minute" moves to a line of its own rather than being split
 * mid-word when the row is too narrow for all of them. Words are short enough
 * (see keyFactsSchema) that a fact always fits inside the card.
 */
export function KeyFactsCard({ data }: { data: KeyFactsData }) {
  const width = data.facts.length === 4 ? 'pointer-fine:basis-[calc(50%-0.25rem)]' : 'pointer-fine:basis-0'
  return (
    <section className={`${cardBase} p-3`} aria-label={data.title ?? 'Key facts'}>
      {data.title && <h3 className="mb-2 break-words text-xs font-semibold text-gray-900">{data.title}</h3>}
      <dl className="flex flex-col gap-2 pointer-fine:flex-row pointer-fine:flex-wrap">
        {data.facts.map((fact, i) => (
          <div
            key={i}
            className={`flex min-w-0 flex-col-reverse justify-end rounded-xl bg-brand-50 px-3 py-2 pointer-fine:min-w-min pointer-fine:grow ${width}`}
          >
            <dt className="mt-0.5 break-words text-[0.6875rem] leading-4 text-gray-600">{fact.label}</dt>
            <dd className="break-words text-lg font-semibold leading-6 text-brand-link">{fact.value}</dd>
          </div>
        ))}
      </dl>
    </section>
  )
}

export function StepsCard({ data }: { data: StepsData }) {
  return (
    <section className={`${cardBase} p-3`} aria-label={data.title}>
      <h3 className="mb-2.5 break-words text-xs font-semibold text-gray-900">{data.title}</h3>
      <ol className="space-y-0">
        {data.steps.map((step, i) => {
          const isLast = i === data.steps.length - 1
          return (
            <li key={i} className="flex gap-2.5">
              <div className="flex flex-col items-center">
                <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-brand-600 text-[0.625rem] font-semibold text-on-brand">
                  {i + 1}
                </span>
                {!isLast && <span className="my-0.5 w-px flex-1 bg-brand-100" />}
              </div>
              <div className={`min-w-0 flex-1 ${isLast ? '' : 'pb-3'}`}>
                <p className="break-words text-xs font-medium leading-5 text-gray-900">{step.title}</p>
                {step.detail && <p className="mt-0.5 break-words text-xs leading-relaxed text-gray-500">{step.detail}</p>}
              </div>
            </li>
          )
        })}
      </ol>
    </section>
  )
}

type StageState = 'done' | 'current' | 'upcoming' | 'plain'

function stageState(index: number, current: number | undefined): StageState {
  if (current === undefined) return 'plain'
  const position = index + 1
  if (position < current) return 'done'
  return position === current ? 'current' : 'upcoming'
}

/**
 * Stages that happen over time, always as one vertical list with a line
 * joining them. When the card marks a current stage, earlier stages show a
 * check, the current one is filled in the brand color with a "Now" badge (so
 * it is never shown by color alone), and later ones are hollow and quieter.
 * Screen readers hear "Done" on earlier stages and the current one is marked
 * with aria-current="step".
 */
export function TimelineCard({ data }: { data: TimelineData }) {
  return (
    <section className={`${cardBase} p-3`} aria-label={data.title}>
      <h3 className="mb-2.5 break-words text-xs font-semibold text-gray-900">{data.title}</h3>
      <ol className="space-y-0">
        {data.stages.map((stage, i) => {
          const state = stageState(i, data.current)
          const isLast = i === data.stages.length - 1
          const lineDone = state === 'done'
          return (
            <li key={i} className="flex gap-2.5" aria-current={state === 'current' ? 'step' : undefined} data-state={state}>
              <div className="flex flex-col items-center" aria-hidden="true">
                <span
                  className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full ${
                    state === 'done'
                      ? 'bg-brand-600 text-on-brand'
                      : state === 'current'
                        ? 'bg-brand-600 ring-4 ring-brand-100'
                        : state === 'upcoming'
                          ? 'border-2 border-gray-300 bg-white'
                          : 'border-2 border-brand-600 bg-white'
                  }`}
                >
                  {state === 'done' && (
                    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={2.5} className="h-2.5 w-2.5">
                      <path d="M3.5 8.5l3 3 6-7" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  )}
                </span>
                {!isLast && <span className={`my-1 w-0.5 flex-1 rounded-full ${lineDone ? 'bg-brand-300' : 'bg-gray-200'}`} />}
              </div>
              <div className={`min-w-0 flex-1 ${isLast ? '' : 'pb-3'}`}>
                <p className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                  <span
                    className={`min-w-0 break-words text-xs leading-5 ${
                      state === 'current' ? 'font-semibold text-gray-900' : state === 'upcoming' ? 'font-medium text-gray-500' : 'font-medium text-gray-900'
                    }`}
                  >
                    {stage.label}
                  </span>
                  {state === 'done' && <span className="sr-only">(done)</span>}
                  {state === 'current' && (
                    <span className="rounded-full bg-brand-50 px-1.5 text-[0.625rem] font-semibold leading-4 text-brand-link">Now</span>
                  )}
                </p>
                <p className={`mt-0.5 break-words text-xs leading-relaxed ${state === 'upcoming' ? 'text-gray-500' : 'text-gray-600'}`}>
                  {stage.detail}
                </p>
              </div>
            </li>
          )
        })}
      </ol>
    </section>
  )
}

/**
 * Two to four options side by side. On a touch screen the options stack, one
 * under another. With a mouse or trackpad they sit side by side, each at least
 * 7rem wide so its points stay readable: two or three share a row when the
 * window is wide enough, and four sit two by two. Nothing scrolls sideways.
 *
 * A highlighted option gets a brand-colored border and a label in text above
 * its title ("Recommended" unless the card names another), so it is never
 * marked by color alone and a screen reader reads the label with the option.
 */
export function ComparisonCard({ data }: { data: ComparisonData }) {
  const width = data.options.length === 4 ? 'pointer-fine:basis-[calc(50%-0.25rem)]' : 'pointer-fine:basis-28'
  return (
    <section className={`${cardBase} p-3`} aria-label={data.title ?? 'Comparison'}>
      {data.title && <h3 className="mb-2 break-words text-xs font-semibold text-gray-900">{data.title}</h3>}
      <ul className="flex flex-col gap-2 pointer-fine:flex-row pointer-fine:flex-wrap">
        {data.options.map((option, i) => {
          const highlighted = data.highlighted === i + 1
          return (
            <li
              key={i}
              data-highlighted={highlighted || undefined}
              className={`flex min-w-0 flex-col rounded-xl border-2 px-3 py-2.5 pointer-fine:grow ${width} ${
                highlighted ? 'border-brand-600 bg-brand-50/40' : 'border-gray-100'
              }`}
            >
              {highlighted && (
                <span className="mb-1.5 max-w-full self-start break-words rounded-full bg-brand-600 px-2 text-[0.625rem] font-semibold leading-4 text-on-brand">
                  {data.highlightLabel ?? 'Recommended'}
                </span>
              )}
              <h4 className="break-words text-xs font-semibold leading-5 text-gray-900">{option.title}</h4>
              {option.value && <p className="break-words text-base font-semibold leading-6 text-brand-link">{option.value}</p>}
              <ul className="mt-1.5 space-y-1">
                {option.points.map((point, j) => (
                  <li key={j} className="flex gap-1.5 text-xs leading-5 text-gray-700">
                    <span className="mt-2 h-1 w-1 shrink-0 rounded-full bg-brand-600" aria-hidden="true" />
                    <span className="min-w-0 flex-1 break-words">{point}</span>
                  </li>
                ))}
              </ul>
            </li>
          )
        })}
      </ul>
    </section>
  )
}

/**
 * Items that share the same attributes, such as integrations by category. Each
 * row is a small box: its first cell is the box's heading, and every other
 * cell sits under the name of its column. Rows stack, so a table of any width
 * reads on a phone with nothing scrolling sideways. The first column's name is
 * read out with each row heading, so a screen reader hears what it is.
 */
export function TableCard({ data }: { data: TableData }) {
  const [first, ...rest] = data.columns
  return (
    <section className={`${cardBase} p-3`} aria-label={data.title ?? 'Table'}>
      {data.title && <h3 className="mb-2 break-words text-xs font-semibold text-gray-900">{data.title}</h3>}
      <ul className="space-y-1.5">
        {data.rows.map((row, i) => (
          <li key={i} className="rounded-xl border border-gray-100 px-3 py-2">
            <h4 className="break-words text-xs font-semibold leading-5 text-gray-900">
              <span className="sr-only">{first}: </span>
              {row[0]}
            </h4>
            <dl className="mt-1 space-y-1">
              {rest.map((column, j) => (
                <div key={j}>
                  <dt className="break-words text-[0.6875rem] font-medium leading-4 text-gray-500">{column}</dt>
                  <dd className="break-words text-xs leading-5 text-gray-700">{row[j + 1]}</dd>
                </div>
              ))}
            </dl>
          </li>
        ))}
      </ul>
    </section>
  )
}

type CopyStatus = 'idle' | 'copied' | 'failed'

/**
 * A command, embed snippet or configuration in a monospace box, with a Copy
 * button. The code is a React text node inside <pre>, so it is shown exactly
 * as written and never read as formatting or links. Long lines scroll sideways
 * inside the box only; the box can be focused, so the keyboard can scroll it.
 *
 * Copy puts the exact code on the clipboard, the button reads "Copied" for a
 * couple of seconds, and screen readers hear "Code copied". Nothing about
 * copying is recorded or sent.
 */
export function CodeSnippetCard({ data }: { data: CodeSnippetData }) {
  const [status, setStatus] = useState<CopyStatus>('idle')
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current)
    },
    []
  )

  async function copy() {
    const ok = await copyPlainText(data.code)
    setStatus(ok ? 'copied' : 'failed')
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => setStatus('idle'), COPY_CONFIRM_MS)
  }

  const label = status === 'copied' ? 'Copied' : status === 'failed' ? "Couldn't copy" : 'Copy'

  return (
    <section className={`${cardBase} p-3`} aria-label={data.title}>
      {/* The title keeps at least 8rem; when the label and Copy don't fit beside
          it, they wrap onto their own line instead of squeezing it. */}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <div className="flex min-w-32 flex-1 items-start gap-2">
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="mt-0.5 shrink-0 text-brand-link" aria-hidden="true">
            <path d="m8 9-4 3 4 3M16 9l4 3-4 3M13.5 6l-3 12" />
          </svg>
          <h3 className="min-w-0 flex-1 break-words text-xs font-semibold text-gray-900">{data.title}</h3>
        </div>
        <div className="ml-auto flex min-w-0 max-w-full items-center gap-2">
          {data.language && (
            <span className="min-w-0 break-all rounded bg-gray-100 px-1.5 font-mono text-[0.625rem] leading-4 text-gray-600">{data.language}</span>
          )}
          <button
            type="button"
            aria-label="Copy code"
            onClick={() => void copy()}
            className="inline-flex min-h-11 min-w-24 shrink-0 items-center justify-center gap-1 rounded-lg border border-brand-200 bg-brand-50 px-2.5 text-[0.6875rem] font-medium text-brand-link hover:bg-brand-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-focus focus-visible:ring-offset-2 pointer-fine:min-h-7"
          >
            {label}
          </button>
        </div>
      </div>
      {/* Long lines scroll sideways in here only. It can take focus, so the
          keyboard can scroll it, and is named for screen readers. */}
      <section
        className="mt-2 max-h-72 overflow-auto rounded-lg bg-gray-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-focus focus-visible:ring-offset-2"
        // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- A sideways-scrolling code box needs keyboard focus so arrow keys can reveal long lines.
        tabIndex={0}
        aria-label={`${data.title}, code`}
      >
        <pre className="w-max min-w-full p-3 font-mono text-[0.6875rem] leading-5 whitespace-pre text-gray-100">
          <code>{data.code}</code>
        </pre>
      </section>
      {/* Announced once per copy; the button's own name stays "Copy code". */}
      <output className="sr-only" aria-live="polite">
        {status === 'copied' ? 'Code copied' : status === 'failed' ? "Couldn't copy the code" : ''}
      </output>
    </section>
  )
}

export function ChoicesCard({ data }: { data: ChoicesData }) {
  const { send, canReply } = useContext(WidgetActionsContext)
  const [picked, setPicked] = useState<string | null>(null)
  const locked = picked !== null || !canReply

  return (
    <section className={`${cardBase} p-3`} aria-label={data.prompt}>
      <p className="mb-2 break-words text-xs font-medium text-gray-900">{data.prompt}</p>
      <div className="flex flex-wrap gap-1.5">
        {data.options.map((option) => {
          const selected = picked === option.label
          return (
            <button
              key={option.label}
              type="button"
              disabled={locked}
              onClick={() => {
                setPicked(option.label)
                send(option.label)
              }}
              className={`max-w-full break-words rounded-2xl border px-3 py-1.5 text-left text-xs font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-focus focus-visible:ring-offset-2 ${
                selected
                  ? 'border-brand-600 bg-brand-600 text-on-brand'
                  : 'border-brand-200 bg-brand-50 text-brand-link hover:border-brand-300 hover:bg-brand-100 disabled:opacity-50 disabled:hover:bg-brand-50'
              }`}
            >
              {option.label}
            </button>
          )
        })}
      </div>
    </section>
  )
}

/**
 * Suggested next questions under an answer. Drawn only while they are live:
 * the newest reply's suggestions, before the visitor has typed or answered. A
 * tap sends the question exactly as written, and the sent question then shows
 * as the visitor's own message, so the buttons are gone for good. Restored
 * threads and older replies show nothing.
 */
export function FollowUpsCard({ data, toolCallId }: { data: FollowUpsData; toolCallId: string }) {
  const { send, canReply, activeFollowUpId } = useContext(WidgetActionsContext)
  if (activeFollowUpId !== toolCallId) return null

  return (
    <section className="w-full max-w-[88%]" aria-label={data.prompt ?? 'Suggested questions'} data-testid="follow-ups">
      <p className="mb-1.5 break-words text-[0.6875rem] font-medium text-gray-500">{data.prompt ?? 'You might also ask'}</p>
      <div className="flex flex-wrap gap-1.5">
        {data.questions.map((question) => (
          <button
            key={question.label}
            type="button"
            disabled={!canReply}
            onClick={() => send(question.label)}
            className="min-h-11 max-w-full break-words rounded-2xl border border-brand-300 bg-white px-3.5 py-2 text-left text-xs font-medium leading-snug text-gray-800 shadow-sm transition-colors hover:border-brand-400 hover:bg-brand-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-focus focus-visible:ring-offset-2 disabled:opacity-50 disabled:hover:bg-white"
          >
            {question.label}
          </button>
        ))}
      </div>
    </section>
  )
}

const CALLOUT_TONES = {
  info: {
    wrap: 'border-blue-100 bg-blue-50',
    icon: 'text-blue-500',
    title: 'text-blue-900',
    body: 'text-blue-800',
    path: 'M12 8v.01M12 11v5m9-4a9 9 0 11-18 0 9 9 0 0118 0z',
  },
  warning: {
    wrap: 'border-amber-100 bg-amber-50',
    icon: 'text-amber-500',
    title: 'text-amber-900',
    body: 'text-amber-800',
    path: 'M12 9v4m0 4h.01M10.3 3.9L2.4 17.5A2 2 0 004.1 20.5h15.8a2 2 0 001.7-3L13.7 3.9a2 2 0 00-3.4 0z',
  },
  success: {
    wrap: 'border-green-100 bg-green-50',
    icon: 'text-green-500',
    title: 'text-green-900',
    body: 'text-green-800',
    path: 'M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z',
  },
} as const

export function CalloutCard({ data }: { data: CalloutData }) {
  const tone = CALLOUT_TONES[data.tone]
  return (
    <aside className={`flex w-full max-w-[88%] gap-2.5 rounded-2xl rounded-bl-sm border p-3 ${tone.wrap}`}>
      <svg
        className={`mt-0.5 h-4 w-4 shrink-0 ${tone.icon}`}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d={tone.path} />
      </svg>
      <div className="min-w-0">
        <p className={`break-words text-xs font-semibold ${tone.title}`}>{data.title}</p>
        <p className={`mt-0.5 break-words text-xs leading-relaxed ${tone.body}`}>{data.body}</p>
      </div>
    </aside>
  )
}

export function LinkCard({ data }: { data: LinkCardData }) {
  const href = safeHttpsUrl(data.url)
  if (!href) return null
  const host = new URL(href).hostname.replace(/^www\./, '')
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className={`${cardBase} group block p-3 transition-colors hover:border-brand-200 hover:bg-brand-50/40 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-focus focus-visible:ring-offset-2`}
    >
      <p className="truncate text-[0.625rem] text-gray-400">{host}</p>
      <p className="mt-0.5 break-words text-xs font-semibold text-gray-900">{data.title}</p>
      {data.description && <p className="mt-0.5 break-words text-xs leading-relaxed text-gray-500">{data.description}</p>}
      <span className="mt-2 inline-flex max-w-full items-center gap-1 text-xs font-medium text-brand-link group-hover:underline">
        <span className="min-w-0 break-words">{data.cta || 'Open'}</span>
        <svg className="h-3 w-3 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.5} aria-hidden="true">
          <path strokeLinecap="round" strokeLinejoin="round" d="M7 17L17 7M9 7h8v8" />
        </svg>
      </span>
    </a>
  )
}

const CONTACT_ICON_PATHS = {
  email: 'M3 8l9 6 9-6M5 5h14a2 2 0 012 2v10a2 2 0 01-2 2H5a2 2 0 01-2-2V7a2 2 0 012-2z',
  phone: 'M3 5a2 2 0 012-2h2.2a1 1 0 01.95.68l1.1 3.3a1 1 0 01-.5 1.2l-1.6.8a11 11 0 005.3 5.3l.8-1.6a1 1 0 011.2-.5l3.3 1.1a1 1 0 01.68.95V19a2 2 0 01-2 2h-1C9.7 21 3 14.3 3 6V5z',
  url: 'M10 14a4 4 0 005.7 0l3-3a4 4 0 00-5.7-5.7l-1 1m-2 8a4 4 0 01-5.7 0 4 4 0 010-5.7l3-3',
} as const

export function ContactCard({ data }: { data: ContactData }) {
  const options = data.options.flatMap((o) => {
    const href = safeContactHref(o.kind, o.value)
    return href ? [{ ...o, href }] : []
  })
  if (options.length === 0) return null
  return (
    <section className={`${cardBase} p-3`} aria-label="Contact options">
      <p className="mb-2 break-words text-xs text-gray-700">{data.message}</p>
      <ul className="space-y-1.5">
        {options.map((o) => (
          <li key={`${o.kind}:${o.value}`}>
            <a
              href={o.href}
              {...(o.kind === 'url' ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
              className="flex items-center gap-2.5 rounded-xl border border-gray-100 bg-gray-50 px-3 py-2 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-focus focus-visible:ring-offset-2 hover:border-brand-200 hover:bg-brand-50"
            >
              <svg
                className="h-3.5 w-3.5 shrink-0 text-brand-link"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={2}
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d={CONTACT_ICON_PATHS[o.kind]} />
              </svg>
              <span className="min-w-0">
                <span className="block break-words text-xs font-medium text-gray-900">{o.label}</span>
                <span className="block break-all text-[0.625rem] text-gray-400">{o.value}</span>
              </span>
            </a>
          </li>
        ))}
      </ul>
    </section>
  )
}

/**
 * The small Sources row under a completed reply: up to three links to the
 * knowledge-base pages the answer drew on, in the order it used them. Titles
 * are plain text, every address is rebuilt through safeHttpsUrl, and each link
 * opens in a new tab. The row wraps onto more lines on a narrow screen instead
 * of making the chat scroll sideways. Nothing is drawn without a usable link.
 */
export function SourceLinksRow({ data }: { data: SourceLinksData }) {
  const links = data.links.flatMap((link) => {
    const href = safeHttpsUrl(link.url)
    return href ? [{ title: link.title, href }] : []
  })
  if (links.length === 0) return null
  return (
    <nav aria-label="Sources" className="pl-8">
      <ul className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[0.6875rem] leading-5">
        <li aria-hidden="true" className="text-gray-500">
          Sources
        </li>
        {links.map((link, i) => (
          <li key={i} className="flex min-w-0 max-w-full items-center">
            {/* The link itself is at least 24px tall, so it is easy to tap. Its text
                flows inline, so the arrow follows the last word when a long title
                wraps, and a title with no spaces still breaks to fit. */}
            <a
              href={link.href}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-block min-h-6 min-w-0 max-w-full rounded py-0.5 font-medium text-brand-link underline-offset-2 [overflow-wrap:anywhere] hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-focus focus-visible:ring-offset-2"
            >
              <span>{link.title}</span>
              <svg viewBox="0 0 24 24" width="10" height="10" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" className="ml-0.5 inline-block align-[-1px]" aria-hidden="true">
                <path d="M7 17 17 7M8 7h9v9" />
              </svg>
              <span className="sr-only">(opens in a new tab)</span>
            </a>
          </li>
        ))}
      </ul>
    </nav>
  )
}
