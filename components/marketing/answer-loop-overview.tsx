'use client'

import { useEffect, useState } from 'react'
import {
  Check,
  CircleAlert,
  FileText,
  MessageSquare,
  Pause,
  Play,
  RotateCcw,
  Send,
  ShieldCheck,
} from 'lucide-react'
import { SupportedChannels } from './supported-channels'
import './answer-loop-overview.css'

const STEPS = [
  {
    icon: MessageSquare,
    title: 'Ask in the community',
    body: 'Members ask in the channels they already use.',
  },
  {
    icon: FileText,
    title: 'Draft from your docs',
    body: 'answerLoops finds the closest articles and drafts a reply that cites them.',
  },
  {
    icon: ShieldCheck,
    title: 'Check the draft',
    body: 'A second AI checks the reply against its sources and scores its confidence.',
  },
  {
    icon: Send,
    title: 'Reply or hand off',
    body: 'Confident replies post where the member asked. Anything else goes to your team.',
  },
]

type Example =
  | { kind: 'question'; text: string; where: string }
  | { kind: 'sources'; sources: string[] }
  | { kind: 'note'; tone: 'ok' | 'warn'; text: string }

// One worked example per run, one line per step, so a visitor sees what each
// step produces rather than only what it is called. The second run is the
// case the docs do not cover: nothing is posted and the team is told instead.
const RUNS: { label: string; examples: Example[] }[] = [
  {
    label: 'Answered from docs',
    examples: [
      {
        kind: 'question',
        text: 'Where can I watch the workshop replay?',
        where: 'Community chat · Member help',
      },
      { kind: 'sources', sources: ['Workshop replay guide', 'Member resource library'] },
      { kind: 'note', tone: 'ok', text: 'Reply matches the cited guides' },
      { kind: 'note', tone: 'ok', text: 'Member gets a link to the replay' },
    ],
  },
  {
    label: 'Docs don’t cover it',
    examples: [
      {
        kind: 'question',
        text: 'Can I bring a guest to the next meetup?',
        where: 'Community forum · Events',
      },
      { kind: 'note', tone: 'warn', text: 'No guide covers the guest policy' },
      { kind: 'note', tone: 'warn', text: 'No source to check it against' },
      { kind: 'note', tone: 'warn', text: 'Your team can pick up the question' },
    ],
  },
]

// One stage per step, then one for the loop back into the docs.
const LOOP_STAGE = STEPS.length
// The diagram opens paused on the last step, with the whole example shown and
// the reply card highlighted. Motion only starts when a visitor presses play.
const FINAL_STAGE = STEPS.length - 1

function ExampleLine({ example }: { example: Example }) {
  if (example.kind === 'question') {
    return (
      <>
        <q>{example.text}</q>
        <span className="loop-example-where">{example.where}</span>
      </>
    )
  }
  if (example.kind === 'sources') {
    return (
      <ul className="loop-example-sources" aria-label="Sources used">
        {example.sources.map((source, index) => (
          <li key={source}>
            [{index + 1}] {source}
          </li>
        ))}
      </ul>
    )
  }
  const Icon = example.tone === 'ok' ? Check : CircleAlert
  return (
    <span className="loop-example-note">
      <Icon size={14} aria-hidden="true" />
      {example.text}
    </span>
  )
}

const TITLE = 'Make your community more valuable to members'

interface AnswerLoopOverviewProps {
  /**
   * Show the diagram's own heading. Off on a docs page, where the page's
   * heading above it already names the section and belongs in the table of
   * contents. The figure is still named for screen readers.
   */
  showTitle?: boolean
  /** Show the row of supported channels under the loop. */
  showChannels?: boolean
}

export function AnswerLoopOverview({
  showTitle = true,
  showChannels = true,
}: AnswerLoopOverviewProps = {}) {
  const [run, setRun] = useState(0)
  const [stage, setStage] = useState(FINAL_STAGE)
  const [paused, setPaused] = useState(true)
  const [reducedMotion, setReducedMotion] = useState(true)
  const [visible, setVisible] = useState(true)

  useEffect(() => {
    const preference = window.matchMedia('(prefers-reduced-motion: reduce)')
    const syncMotion = () => setReducedMotion(preference.matches)
    const syncVisibility = () => setVisible(!document.hidden)
    syncMotion()
    syncVisibility()
    preference.addEventListener('change', syncMotion)
    document.addEventListener('visibilitychange', syncVisibility)
    return () => {
      preference.removeEventListener('change', syncMotion)
      document.removeEventListener('visibilitychange', syncVisibility)
    }
  }, [])

  useEffect(() => {
    if (paused || reducedMotion || !visible) return
    const timer = window.setTimeout(
      () => {
        if (stage === LOOP_STAGE) {
          setStage(0)
          setRun((current) => (current + 1) % RUNS.length)
          return
        }
        setStage((current) => current + 1)
      },
      stage === LOOP_STAGE ? 2600 : 2000,
    )
    return () => window.clearTimeout(timer)
  }, [stage, paused, reducedMotion, visible])

  // Without motion the diagram reads like the static README image: no
  // highlight, and every step of the chosen example is shown at once.
  const animated = !reducedMotion
  const stepState = (index: number) => {
    if (!animated) return 'static'
    if (stage === LOOP_STAGE) return index === 1 ? 'active' : 'done'
    return index === stage ? 'active' : index < stage ? 'done' : 'idle'
  }
  // A paused diagram never reaches the later steps, so it shows the whole
  // chosen example at once. Otherwise picking an example while paused would
  // only change the first card.
  const exampleShown = (index: number) => !animated || paused || index <= stage
  const examples = RUNS[run].examples
  // The loop back into the docs lights up in the last beat of a run, and in
  // the paused view, so the still diagram shows the reply and the loop together.
  const returnActive = stage === LOOP_STAGE || (paused && stage === FINAL_STAGE)

  return (
    <figure
      className="loop-overview not-prose"
      aria-labelledby={showTitle ? 'loop-overview-title' : undefined}
      aria-label={showTitle ? undefined : TITLE}
      data-stage={animated ? stage : undefined}
      data-run={run}
      data-playing={(animated && !paused) || undefined}
    >
      <div className="loop-overview-head" data-untitled={!showTitle || undefined}>
        {showTitle && (
          <h2 id="loop-overview-title" className="loop-overview-title">
            {TITLE}
          </h2>
        )}
        <div className="loop-overview-controls">
          <div className="loop-run-picker" role="group" aria-label="Example">
            {RUNS.map((item, index) => (
              <button
                key={item.label}
                type="button"
                aria-pressed={run === index}
                onClick={() => {
                  setRun(index)
                  // Paused, a pick shows that example's finished state.
                  // Playing, it restarts the walk-through from the question.
                  setStage(paused ? FINAL_STAGE : 0)
                }}
              >
                {item.label}
              </button>
            ))}
          </div>
          {animated && (
            <button
              type="button"
              className="loop-overview-toggle"
              onClick={() => {
                // Play always starts the walk-through from the first step.
                if (paused) setStage(0)
                setPaused(!paused)
              }}
              aria-label={
                paused ? 'Play diagram animation' : 'Pause diagram animation'
              }
            >
              {paused ? <Play size={13} /> : <Pause size={13} />}
            </button>
          )}
        </div>
      </div>

      <ol className="loop-steps">
        {STEPS.map(({ icon: Icon, title, body }, index) => (
          <li
            key={title}
            className="loop-step"
            data-final={index === STEPS.length - 1 || undefined}
            data-state={stepState(index)}
          >
            <Icon size={28} strokeWidth={1.8} aria-hidden="true" />
            <div className="loop-step-text">
              <h3>{title}</h3>
              <p>{body}</p>
            </div>
            <div
              className="loop-example"
              data-tone={
                examples[index].kind === 'note' ? examples[index].tone : undefined
              }
              data-shown={exampleShown(index)}
              aria-hidden={!exampleShown(index) || undefined}
            >
              <ExampleLine example={examples[index]} />
            </div>
          </li>
        ))}
      </ol>

      <div
        className="loop-return"
        data-state={animated ? (returnActive ? 'active' : 'idle') : 'static'}
      >
        <span>
          <RotateCcw size={13} aria-hidden="true" />
          Save good answers to the knowledge base for next time
        </span>
      </div>

      {showChannels && (
        <div
          id="integrations"
          className="loop-channels scroll-mt-20"
          role="group"
          aria-label="Supported channels"
        >
          <SupportedChannels variant="labels" />
        </div>
      )}
    </figure>
  )
}
