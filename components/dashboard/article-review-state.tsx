'use client'

import { useActionState, useEffect, useId, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  clearReviewFlagAction,
  flagArticleForReviewAction,
  restoreArticleAction,
  supersedeArticleAction,
  type ReviewStateActionState,
} from '@/lib/actions/kb'
import { REPLACEMENT_URL_MAX, REVIEW_EFFECT, REVIEW_NOTE_MAX, TITLE_SEARCH_MAX } from '@/lib/kb/review-state'
import type { ArticleReview } from '@/types'

type Mode = 'flag' | 'clear' | 'supersede' | 'restore'

/** An article another one can be replaced by. */
export interface ReplacementOption {
  id: number
  question: string
}

const SEARCH_MIN_CHARS = 2
const SEARCH_DEBOUNCE_MS = 300

type SearchStatus = 'idle' | 'loading' | 'done' | 'error'

/**
 * Finds the article that replaces another by searching titles. It asks the
 * server only once at least two characters are typed and typing has paused,
 * and ignores any answer that a newer search has made out of date. The chosen
 * article travels in a hidden `replacementArticleId` field.
 */
function ReplacementSearch({
  articleId,
  inputId,
  selected,
  onSelect,
}: {
  articleId: number
  inputId: string
  selected: ReplacementOption | null
  onSelect: (option: ReplacementOption | null) => void
}) {
  const [query, setQuery] = useState('')
  // The results and status belong to the text they answered (`answered`), so
  // text that has changed since never shows an earlier search's list.
  const [answered, setAnswered] = useState('')
  const [results, setResults] = useState<ReplacementOption[]>([])
  const [searchStatus, setStatus] = useState<SearchStatus>('idle')
  const inputRef = useRef<HTMLInputElement>(null)
  const changeRowRef = useRef<HTMLDivElement>(null)
  const previousSelected = useRef(selected)

  // Keep keyboard focus in place when the view swaps: choosing a result lands on
  // "Change article", and changing the article lands back on the search box.
  // Opening the step does not move focus, because nothing has changed yet.
  useEffect(() => {
    const before = previousSelected.current
    previousSelected.current = selected
    if (!before && selected) changeRowRef.current?.querySelector('button')?.focus()
    else if (before && !selected) inputRef.current?.focus()
  }, [selected])

  useEffect(() => {
    const q = query.trim()
    // Text too short to search shows nothing (see `searching` below), so there
    // is no state to reset here.
    if (q.length < SEARCH_MIN_CHARS) return
    const controller = new AbortController()
    const timer = setTimeout(async () => {
      setStatus('loading')
      try {
        const res = await fetch(`/api/kb/titles?q=${encodeURIComponent(q)}`, { signal: controller.signal })
        if (!res.ok) throw new Error('search failed')
        const body = (await res.json()) as { titles?: ReplacementOption[] }
        if (controller.signal.aborted) return
        setResults(Array.isArray(body.titles) ? body.titles : [])
        setAnswered(q)
        setStatus('done')
      } catch {
        if (controller.signal.aborted) return
        setResults([])
        setAnswered(q)
        setStatus('error')
      }
    }, SEARCH_DEBOUNCE_MS)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [query])

  // Below the minimum length nothing is searched and nothing from an earlier
  // search is shown.
  const searching = query.trim().length >= SEARCH_MIN_CHARS
  const current = searching && answered === query.trim()
  const status: SearchStatus = !searching ? 'idle' : current ? searchStatus : searchStatus === 'loading' ? 'loading' : 'idle'
  const shown = current ? results.filter((r) => r.id !== articleId) : []

  if (selected) {
    return (
      <div ref={changeRowRef} className="flex min-w-0 flex-wrap items-center gap-2">
        <input type="hidden" name="replacementArticleId" value={selected.id} />
        <p className="min-w-0 flex-1 basis-full break-words text-sm text-slate-800 sm:basis-0">{selected.question}</p>
        <Button type="button" size="sm" variant="secondary" onClick={() => onSelect(null)}>
          Change article
        </Button>
      </div>
    )
  }

  return (
    <div className="space-y-1.5">
      <label htmlFor={inputId} className="sr-only">
        Search for the replacement article
      </label>
      <input
        ref={inputRef}
        id={inputId}
        type="search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        autoComplete="off"
        maxLength={TITLE_SEARCH_MAX}
        placeholder="Search articles by title"
        className="w-full min-w-0 rounded-md border border-gray-200 px-3 py-2 text-sm"
      />
      {status === 'loading' && (
        <p role="status" className="text-xs text-slate-600">
          Searching…
        </p>
      )}
      {status === 'error' && (
        <p role="status" className="text-xs text-red-600">
          Couldn&apos;t search articles. Try again.
        </p>
      )}
      {status === 'done' && shown.length === 0 && (
        <p role="status" className="text-xs text-slate-600">
          No matching articles.
        </p>
      )}
      {status === 'done' && shown.length > 0 && (
        <p role="status" className="sr-only">
          {shown.length === 1 ? '1 matching article' : `${shown.length} matching articles`}
        </p>
      )}
      {shown.length > 0 && (
        <ul aria-label="Matching articles" className="max-h-56 divide-y divide-gray-100 overflow-y-auto rounded-md border border-gray-200">
          {shown.map((r) => (
            <li key={r.id}>
              <button
                type="button"
                onClick={() => onSelect(r)}
                className="w-full break-words px-3 py-2 text-left text-sm text-slate-800 hover:bg-slate-50 focus-visible:bg-slate-50"
              >
                {r.question}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function formatDate(iso: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime())
    ? iso
    : d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })
}

function when(review: ArticleReview): string {
  const date = review.at ? formatDate(review.at) : ''
  return review.by_name ? `${date} by ${review.by_name}` : date
}

/** The state in words; the icon is decoration, so the state is never carried by color alone. */
function StatusLine({ review }: { review: ArticleReview }) {
  if (review.state === 'needs_review') {
    return (
      <p className="min-w-0 break-words text-xs text-amber-700">
        <span aria-hidden="true">⚑ </span>
        Needs review{review.at ? ` (flagged ${when(review)})` : ''}. Still used for answers.
      </p>
    )
  }
  if (review.state === 'superseded') {
    return (
      <div className="min-w-0 space-y-0.5">
        <p className="break-words text-xs font-medium text-slate-700">
          Superseded{review.at ? ` (${when(review)})` : ''}. Not used for answers.
        </p>
        <Replacement review={review} />
      </div>
    )
  }
  return null
}

function Replacement({ review }: { review: ArticleReview }) {
  const r = review.replacement
  if (r?.kind === 'article') {
    return (
      <p className="break-words text-xs text-slate-600">
        Replaced by{' '}
        <a href={`#article-${r.article_id}`} className="text-brand-600 hover:underline">
          {r.question}
        </a>
      </p>
    )
  }
  if (r?.kind === 'url') {
    return (
      <p className="break-all text-xs text-slate-600">
        Replaced by{' '}
        <a href={r.url} target="_blank" rel="noopener noreferrer" className="text-brand-600 hover:underline">
          {r.url}
        </a>
      </p>
    )
  }
  return <p className="text-xs text-slate-600">Its replacement was deleted. It stays out of answers until restored.</p>
}

/**
 * One confirmation step: says what the action does to customer answers, then
 * runs it. Each step has its own form state, so an error from one never shows
 * on another.
 */
function ConfirmStep({
  action,
  effect,
  submitLabel,
  pendingLabel,
  articleId,
  onDone,
  onCancel,
  submitDisabled = false,
  children,
}: {
  action: (prev: ReviewStateActionState, formData: FormData) => Promise<ReviewStateActionState>
  effect: string
  submitLabel: string
  pendingLabel: string
  articleId: number
  onDone: () => void
  onCancel: () => void
  /** Holds the submit button back until the step has what it needs. */
  submitDisabled?: boolean
  children?: React.ReactNode
}) {
  const [state, formAction, pending] = useActionState(
    async (prev: ReviewStateActionState, formData: FormData): Promise<ReviewStateActionState> => {
      const result = await action(prev, formData)
      if (result && 'ok' in result) onDone()
      return result
    },
    null
  )

  return (
    <form action={formAction} className="space-y-2">
      <input type="hidden" name="articleId" value={articleId} />
      {children}
      <p className="break-words rounded-md bg-slate-50 px-3 py-2 text-xs text-slate-700">{effect}</p>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" size="sm" disabled={pending || submitDisabled}>
          {pending ? pendingLabel : submitLabel}
        </Button>
        <Button type="button" size="sm" variant="secondary" onClick={onCancel} disabled={pending}>
          Cancel
        </Button>
        {state && 'error' in state && (
          <p role="alert" className="min-w-0 break-words text-xs text-red-600">
            {state.error}
          </p>
        )}
      </div>
    </form>
  )
}

/**
 * The review state of one article and the controls that change it. Any member
 * can flag an article or clear a flag; neither changes what customers are
 * answered. Superseding and restoring do, so those controls show only when
 * `canSupersede` is set (owners and admins; the actions enforce it as well).
 */
export function ArticleReviewStateControl({
  articleId,
  review,
  canSupersede,
  onChanged,
}: {
  articleId: number
  review: ArticleReview
  canSupersede: boolean
  onChanged?: () => void
}) {
  const [mode, setMode] = useState<Mode | null>(null)
  // Controlled, because React resets an uncontrolled form after every action,
  // including a failed one, which would throw away what the person just typed.
  const [note, setNote] = useState('')
  const [kind, setKind] = useState<'article' | 'url'>('article')
  const [replacement, setReplacement] = useState<ReplacementOption | null>(null)
  const [url, setUrl] = useState('')
  const ids = useId()

  function open(next: Mode) {
    if (next === 'supersede') setKind('article')
    setMode(next)
  }

  function close() {
    setMode(null)
    setNote('')
    setReplacement(null)
    setUrl('')
  }

  function done() {
    close()
    onChanged?.()
  }

  const buttons: { mode: Mode; label: string }[] = []
  if (review.state === 'current') buttons.push({ mode: 'flag', label: 'Flag for review' })
  if (review.state === 'needs_review') buttons.push({ mode: 'clear', label: 'Clear review flag' })
  if (canSupersede && review.state !== 'superseded') buttons.push({ mode: 'supersede', label: 'Mark as superseded' })
  if (canSupersede && review.state === 'superseded') buttons.push({ mode: 'restore', label: 'Restore to answers' })

  return (
    <div className="mt-3 space-y-1.5 border-t border-gray-100 pt-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        {/* Full width on phones so the status never shares a row with up to two buttons. */}
        <div className="min-w-0 flex-1 basis-full sm:basis-0">
          <StatusLine review={review} />
        </div>
        {mode === null &&
          buttons.map((b) => (
            <Button key={b.mode} type="button" size="sm" variant="secondary" onClick={() => open(b.mode)}>
              {b.label}
            </Button>
          ))}
      </div>

      {review.state === 'needs_review' && review.note && (
        <p className="break-words text-xs text-slate-600">
          <span className="font-medium">Reason:</span> {review.note}
        </p>
      )}

      {mode === 'flag' && (
        <ConfirmStep
          action={flagArticleForReviewAction}
          effect={REVIEW_EFFECT.flag}
          submitLabel="Flag for review"
          pendingLabel="Saving…"
          articleId={articleId}
          onDone={done}
          onCancel={close}
        >
          <label htmlFor={`${ids}-note`} className="block text-xs font-medium text-slate-700">
            Reason (optional)
          </label>
          <textarea
            id={`${ids}-note`}
            name="note"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={REVIEW_NOTE_MAX}
            rows={2}
            placeholder="For example, what looks out of date"
            className="w-full rounded-md border border-gray-200 px-3 py-2 text-sm"
          />
        </ConfirmStep>
      )}

      {mode === 'clear' && (
        <ConfirmStep
          action={clearReviewFlagAction}
          effect={REVIEW_EFFECT.clearFlag}
          submitLabel="Clear review flag"
          pendingLabel="Saving…"
          articleId={articleId}
          onDone={done}
          onCancel={close}
        />
      )}

      {mode === 'supersede' && (
        <ConfirmStep
          action={supersedeArticleAction}
          effect={REVIEW_EFFECT.supersede}
          submitLabel="Mark as superseded"
          pendingLabel="Saving…"
          articleId={articleId}
          onDone={done}
          onCancel={close}
          submitDisabled={kind === 'article' && replacement === null}
        >
          <fieldset className="space-y-2">
            <legend className="text-xs font-medium text-slate-700">Replaced by</legend>
            <div className="flex flex-wrap gap-x-4 gap-y-1">
              <label className="flex items-center gap-2 py-2 text-xs text-slate-700 sm:py-1">
                <input
                  type="radio"
                  name="replacementKind"
                  value="article"
                  checked={kind === 'article'}
                  onChange={() => setKind('article')}
                  className="h-4 w-4 accent-brand-600"
                />
                Another article
              </label>
              <label className="flex items-center gap-2 py-2 text-xs text-slate-700 sm:py-1">
                <input
                  type="radio"
                  name="replacementKind"
                  value="url"
                  checked={kind === 'url'}
                  onChange={() => setKind('url')}
                  className="h-4 w-4 accent-brand-600"
                />
                A documentation link
              </label>
            </div>
            {kind === 'article' ? (
              <>
                <ReplacementSearch
                  articleId={articleId}
                  inputId={`${ids}-article`}
                  selected={replacement}
                  onSelect={setReplacement}
                />
              </>
            ) : (
              <>
                <label htmlFor={`${ids}-url`} className="sr-only">
                  Documentation link
                </label>
                <input
                  id={`${ids}-url`}
                  name="replacementUrl"
                  type="url"
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  required
                  maxLength={REPLACEMENT_URL_MAX}
                  placeholder="https://docs.example.com/page"
                  className="w-full min-w-0 rounded-md border border-gray-200 px-3 py-2 text-sm"
                />
              </>
            )}
          </fieldset>
        </ConfirmStep>
      )}

      {mode === 'restore' && (
        <ConfirmStep
          action={restoreArticleAction}
          effect={REVIEW_EFFECT.restore}
          submitLabel="Restore to answers"
          pendingLabel="Saving…"
          articleId={articleId}
          onDone={done}
          onCancel={close}
        />
      )}
    </div>
  )
}
