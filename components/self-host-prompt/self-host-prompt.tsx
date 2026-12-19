'use client'

import { useState } from 'react'
import { dismissPromptAction } from '@/lib/actions/self-host-prompt'
import { formatStarCount, promptCopy, promptHref } from '@/lib/self-host-prompts/copy'
import { MOMENT_ASK, type PromptMoment } from '@/lib/self-host-prompts/moments'

interface SelfHostPromptProps {
  moment: PromptMoment
  /** 'toast' floats in the corner (after approving an answer); 'card' sits in the page (dashboard). */
  variant: 'toast' | 'card'
  /** The repository's public star count, when it could be read. Shown on the star ask only. */
  starCount?: number | null
}

/**
 * A self-hosted prompt: a request to star the repository, or to share
 * feedback. The server decides whether it appears at all; this only renders
 * it and records the person's answer. Every choice hides it at once:
 * following the link and "Don't ask again" for good, "Not now" for 60 days.
 */
export function SelfHostPrompt({ moment, variant, starCount }: SelfHostPromptProps) {
  const [hidden, setHidden] = useState(false)
  if (hidden) return null

  const { title, body, cta, label } = promptCopy(moment)
  const isStar = MOMENT_ASK[moment] === 'star'

  function answer(kind: 'snooze' | 'forever') {
    setHidden(true)
    // Hidden either way. If saving fails the prompt can come back on a later
    // visit, which is the safe direction for a request that is easy to ignore.
    void dismissPromptAction(moment, kind).catch(() => {})
  }

  const frame =
    variant === 'toast'
      ? 'fixed inset-x-4 bottom-4 z-50 sm:inset-x-auto sm:right-5 sm:bottom-5 sm:w-96 rounded-xl border border-slate-200 bg-white p-4 shadow-xl'
      : 'rounded-2xl border border-[#c4dfe2] bg-[#f3fafa] p-4'

  return (
    <section
      role={variant === 'toast' ? 'status' : 'region'}
      aria-label={label}
      data-self-host-prompt={moment}
      className={frame}
    >
      <div className="flex items-start gap-3">
        <span aria-hidden="true" className={`mt-0.5 text-lg leading-none ${isStar ? 'text-amber-500' : 'text-[#168396]'}`}>
          {isStar ? '★' : '✎'}
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold text-[#082e50]">{title}</p>
          <p className="mt-1 text-sm text-slate-600">{body}</p>
          <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2">
            <a
              href={promptHref(moment)}
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => setHidden(true)}
              className="inline-flex items-center gap-1.5 rounded-md bg-[#082e50] px-3 py-1.5 text-xs font-semibold text-white transition hover:brightness-110"
            >
              {cta}
              {isStar && typeof starCount === 'number' && (
                <span className="font-normal text-white/80">· {formatStarCount(starCount)}</span>
              )}
            </a>
            <button
              type="button"
              onClick={() => answer('snooze')}
              className="rounded-md px-2 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-100"
            >
              Not now
            </button>
            <button
              type="button"
              onClick={() => answer('forever')}
              className="rounded-md px-2 py-1.5 text-xs font-medium text-slate-500 hover:bg-slate-100"
            >
              Don&apos;t ask again
            </button>
          </div>
        </div>
      </div>
    </section>
  )
}
