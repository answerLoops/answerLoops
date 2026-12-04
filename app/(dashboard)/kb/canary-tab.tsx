'use client'

import { useCallback, useEffect, useId, useState } from 'react'
import Link from 'next/link'
import { MAX_CANARY_QUESTION_CHARS } from '@/lib/kb/canary'

interface StaleHit {
  phrase: string
  articleId: number
}

interface LastResult {
  runId: number
  outcome: 'pass' | 'fail' | 'error'
  missing: string[]
  stale: StaleHit[]
  articleIds: number[]
  checkedAt: string
  editedSince: boolean
}

export interface Canary {
  id: number
  question: string
  mustInclude: string[]
  mustNotInclude: string[]
  note: string | null
  lastResult: LastResult | null
}

interface Run {
  id: number
  trigger: 'sync' | 'embedding_change' | 'manual'
  status: 'running' | 'completed' | 'skipped' | 'failed'
  skipReason: string | null
  total: number
  passed: number
  failed: number
  errored: number
  startedAt: string
  finishedAt: string | null
}

interface CanariesResponse {
  canaries: Canary[]
  latestRun: Run | null
  articles: Record<string, string>
  limit: number
  canManage: boolean
  /** Whether automatic replies are held for review while a canary fails. */
  holdAutoReplies: boolean
  /** With ?pin=<articleId>: that article's question, or null when it isn't one of this workspace's. */
  pinQuestion?: string | null
}

export interface CanaryCounts {
  failing: number
}

const TRIGGER_LABEL: Record<Run['trigger'], string> = {
  sync: 'after a sync',
  embedding_change: 'after an embedding change',
  manual: 'on request',
}

function formatTime(iso: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
}

/**
 * Whether a canary's latest check found the wrong answer, and that result still
 * applies. This is what holds automatic replies; a canary that couldn't be
 * checked doesn't.
 */
export function isFailingCheck(c: Canary): boolean {
  return !!c.lastResult && !c.lastResult.editedSince && c.lastResult.outcome === 'fail'
}

/** Whether a canary's latest result counts as failing right now. */
export function isFailing(c: Canary): boolean {
  return !!c.lastResult && !c.lastResult.editedSince && c.lastResult.outcome !== 'pass'
}

function linesToPhrases(text: string): string[] {
  return text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
}

/** A sentence describing the latest run, or null before the first one. */
function runSummary(run: Run | null): string | null {
  if (!run) return null
  const when = formatTime(run.finishedAt ?? run.startedAt)
  if (run.status === 'running') return 'Checking canary questions…'
  if (run.status === 'skipped') return `Last check ${TRIGGER_LABEL[run.trigger]} was skipped${when ? ` (${when})` : ''}: ${run.skipReason ?? 'no reason given'}`
  if (run.status === 'failed') return `Last check ${TRIGGER_LABEL[run.trigger]} did not finish${when ? ` (${when})` : ''}. Run it again.`
  const notPassing = run.failed + run.errored
  const outcome = notPassing === 0 ? `all ${run.total} passed` : `${notPassing} of ${run.total} did not pass`
  return `Last checked ${TRIGGER_LABEL[run.trigger]}${when ? `, ${when}` : ''}: ${outcome}.`
}

function ResultBadge({ result }: { result: LastResult | null }) {
  if (!result) return <span className="whitespace-nowrap rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-600">Not checked yet</span>
  if (result.editedSince) return <span className="whitespace-nowrap rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-600">Edited since last check</span>
  if (result.outcome === 'pass') return <span className="whitespace-nowrap rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-medium text-emerald-800">Passing</span>
  if (result.outcome === 'error') return <span className="whitespace-nowrap rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800">Couldn&apos;t check</span>
  return <span className="whitespace-nowrap rounded-full bg-red-100 px-2 py-0.5 text-xs font-medium text-red-800">Failing</span>
}

function ArticleLink({ id, articles }: { id: number; articles: Record<string, string> }) {
  const title = articles[String(id)]
  if (!title) return <span className="text-slate-500">an article that has since been removed</span>
  return (
    <Link href={`/kb#article-${id}`} className="break-words font-medium text-blue-700 hover:underline">
      {title}
    </Link>
  )
}

function FailureDetail({ result, articles }: { result: LastResult; articles: Record<string, string> }) {
  if (result.editedSince || result.outcome === 'pass') return null
  if (result.outcome === 'error') {
    return <p className="mt-2 text-sm text-amber-800">This question couldn&apos;t be checked on the last run. It will be tried again next time.</p>
  }
  return (
    <ul className="mt-2 space-y-1 text-sm text-red-800">
      {result.missing.length > 0 && result.articleIds.length === 0 && (
        <li>No published article came up for this question, so nothing could include the expected answer.</li>
      )}
      {result.missing.map((phrase) => (
        <li key={`m-${phrase}`} className="break-words">
          Missing: <span className="font-medium">&ldquo;{phrase}&rdquo;</span>
          {result.articleIds.length > 0 && ' is not in any of the articles the assistant would use.'}
        </li>
      ))}
      {result.stale.map((hit) => (
        <li key={`s-${hit.phrase}`} className="break-words">
          Still says <span className="font-medium">&ldquo;{hit.phrase}&rdquo;</span> in <ArticleLink id={hit.articleId} articles={articles} />.
        </li>
      ))}
    </ul>
  )
}

interface FormValues {
  question: string
  mustInclude: string
  mustNotInclude: string
  note: string
}

const EMPTY_FORM: FormValues = { question: '', mustInclude: '', mustNotInclude: '', note: '' }

function CanaryForm({
  initial,
  submitLabel,
  onSubmit,
  onCancel,
}: {
  initial: FormValues
  submitLabel: string
  onSubmit: (values: FormValues) => Promise<string | null>
  onCancel: () => void
}) {
  const [values, setValues] = useState(initial)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const id = useId()

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setSaving(true)
    setError(null)
    const problem = await onSubmit(values)
    setSaving(false)
    if (problem) setError(problem)
  }

  const field = 'mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500'
  return (
    <form onSubmit={submit} className="space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-4">
      <div>
        <label htmlFor={`${id}-q`} className="text-sm font-medium text-slate-800">Question</label>
        <input
          id={`${id}-q`}
          value={values.question}
          onChange={(e) => setValues({ ...values, question: e.target.value })}
          placeholder="How long do refunds take?"
          className={field}
        />
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor={`${id}-in`} className="text-sm font-medium text-slate-800">Must include</label>
          <p className="text-xs text-slate-500">One phrase per line. Every one has to be there.</p>
          <textarea
            id={`${id}-in`}
            rows={3}
            value={values.mustInclude}
            onChange={(e) => setValues({ ...values, mustInclude: e.target.value })}
            placeholder="14 days"
            className={field}
          />
        </div>
        <div>
          <label htmlFor={`${id}-out`} className="text-sm font-medium text-slate-800">Must not include (optional)</label>
          <p className="text-xs text-slate-500">Old wording that should be gone. One per line.</p>
          <textarea
            id={`${id}-out`}
            rows={3}
            value={values.mustNotInclude}
            onChange={(e) => setValues({ ...values, mustNotInclude: e.target.value })}
            placeholder="30 days"
            className={field}
          />
        </div>
      </div>
      <div>
        <label htmlFor={`${id}-note`} className="text-sm font-medium text-slate-800">Note (optional)</label>
        <input
          id={`${id}-note`}
          value={values.note}
          onChange={(e) => setValues({ ...values, note: e.target.value })}
          placeholder="Refund policy changed in March"
          className={field}
        />
      </div>
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="submit" disabled={saving} className="rounded-lg bg-[#082e50] px-3 py-2 text-sm font-medium text-white disabled:opacity-60">
          {saving ? 'Saving…' : submitLabel}
        </button>
        <button type="button" onClick={onCancel} className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium text-slate-700 hover:bg-white">
          Cancel
        </button>
      </div>
    </form>
  )
}

const RUNNING_POLL_MS = 5_000

async function fetchCanaries(pinArticleId?: number | null): Promise<CanariesResponse> {
  const res = await fetch(pinArticleId ? `/api/kb/canaries?pin=${pinArticleId}` : '/api/kb/canaries')
  if (!res.ok) throw new Error(`canaries request failed: ${res.status}`)
  return (await res.json()) as CanariesResponse
}

async function saveCanary(url: string, method: 'POST' | 'PATCH', values: FormValues): Promise<string | null> {
  try {
    const res = await fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        question: values.question,
        mustInclude: linesToPhrases(values.mustInclude),
        mustNotInclude: linesToPhrases(values.mustNotInclude),
        note: values.note,
      }),
    })
    if (res.ok) return null
    const body = (await res.json().catch(() => ({}))) as { error?: string }
    return body.error ?? 'Could not save the canary question.'
  } catch {
    return 'Could not reach the server.'
  }
}

/**
 * Canary questions: a few questions an owner pins with the phrases their answer
 * must (and must not) contain. They're re-checked after every sync and on
 * request, so a docs change is only done once the assistant still finds the
 * right answer.
 */
export function CanaryTab({
  onCountsChange,
  pinArticleId,
  onPinHandled,
}: {
  onCountsChange?: (counts: CanaryCounts) => void
  /** An article to start a canary from ("Pin as canary"): its question fills in the add form. */
  pinArticleId?: number | null
  /** Called once the pin request has been used, so the page can drop it from the address. */
  onPinHandled?: () => void
}) {
  const [data, setData] = useState<CanariesResponse | null>(null)
  const [failed, setFailed] = useState(false)
  const [adding, setAdding] = useState(false)
  const [addInitial, setAddInitial] = useState<FormValues>(EMPTY_FORM)
  const [savingHold, setSavingHold] = useState(false)
  const [editingId, setEditingId] = useState<number | null>(null)
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null)
  const [running, setRunning] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)

  const apply = useCallback(
    (body: CanariesResponse) => {
      setData(body)
      setFailed(false)
      onCountsChange?.({ failing: body.canaries.filter(isFailing).length })
    },
    [onCountsChange]
  )

  const load = useCallback(async () => {
    try {
      apply(await fetchCanaries())
    } catch {
      setFailed(true)
    }
  }, [apply])

  useEffect(() => {
    let cancelled = false
    fetchCanaries()
      .then((body) => { if (!cancelled) apply(body) })
      .catch(() => { if (!cancelled) setFailed(true) })
    return () => { cancelled = true }
  }, [apply])

  // "Pin as canary" lands here with an article id: open the add form with that
  // article's question filled in. The phrases are left for the owner, since
  // only they know which fact matters.
  useEffect(() => {
    if (!pinArticleId) return
    let cancelled = false
    fetchCanaries(pinArticleId)
      .then((body) => {
        if (cancelled) return
        apply(body)
        if (!body.canManage) return
        if (body.canaries.length >= body.limit) {
          setNotice(`You have ${body.limit} canary questions, the most a workspace can keep. Delete one to pin another.`)
        } else if (typeof body.pinQuestion === 'string') {
          setAddInitial({ ...EMPTY_FORM, question: body.pinQuestion.slice(0, MAX_CANARY_QUESTION_CHARS) })
          setEditingId(null)
          setAdding(true)
        } else {
          setNotice("That article isn't in this workspace's knowledge base any more, so nothing was filled in.")
        }
      })
      .catch(() => {
        if (cancelled) return
        // With the list already showing, the full-page alert never appears,
        // so say why the form didn't open instead of doing nothing.
        setFailed(true)
        setNotice('Could not load that article to pin it. Use "Pin as canary" again to retry.')
      })
      .finally(() => { if (!cancelled) onPinHandled?.() })
    return () => { cancelled = true }
  }, [pinArticleId, apply, onPinHandled])

  const changeHold = async (on: boolean) => {
    if (!data) return
    setSavingHold(true)
    setNotice(null)
    setData({ ...data, holdAutoReplies: on })
    try {
      const res = await fetch('/api/kb/canaries/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ holdAutoReplies: on }),
      })
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string }
        setData((d) => (d ? { ...d, holdAutoReplies: !on } : d))
        setNotice(body.error ?? 'Could not change the setting.')
      }
    } catch {
      setData((d) => (d ? { ...d, holdAutoReplies: !on } : d))
      setNotice('Could not reach the server.')
    }
    setSavingHold(false)
  }

  // A check started by a sync (or another admin) shows as running; look again
  // shortly so its results replace the spinner without a page refresh.
  const runInProgress = data?.latestRun?.status === 'running'
  useEffect(() => {
    if (!runInProgress) return
    const timer = setInterval(() => { load() }, RUNNING_POLL_MS)
    return () => clearInterval(timer)
  }, [runInProgress, load])

  const runNow = async () => {
    setRunning(true)
    setNotice(null)
    try {
      const res = await fetch('/api/kb/canaries/run', { method: 'POST' })
      const body = (await res.json().catch(() => ({}))) as { error?: string; ran?: boolean }
      if (!res.ok) setNotice(body.error ?? 'Could not check the canary questions.')
      else if (body.ran === false) setNotice('A check is already running. Its results will show here when it finishes.')
    } catch {
      setNotice('Could not reach the server.')
    }
    await load()
    setRunning(false)
  }

  const remove = async (id: number) => {
    setConfirmDeleteId(null)
    try {
      const res = await fetch(`/api/kb/canaries/${id}`, { method: 'DELETE' })
      if (!res.ok) setNotice('Could not delete the canary question.')
    } catch {
      setNotice('Could not reach the server.')
    }
    await load()
  }

  if (failed && !data) {
    return <p role="alert" className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">Could not load canary questions. Refresh to try again.</p>
  }
  if (!data) return <p className="py-10 text-center text-sm text-slate-400">Loading…</p>

  const { canaries, latestRun, articles, limit, canManage, holdAutoReplies } = data
  const atCap = canaries.length >= limit
  const failingChecks = canaries.filter(isFailingCheck).length
  const summary = runSummary(latestRun)
  const checking = running || latestRun?.status === 'running'

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <p className="text-sm text-slate-500">
            Pin questions whose answers must stay right. After every sync they&apos;re run through the same search the assistant uses, and each one passes only when the articles it finds still say what you expect.
          </p>
          {summary && <p className="mt-2 break-words text-sm font-medium text-slate-700">{summary}</p>}
        </div>
        {canManage && canaries.length > 0 && (
          <div className="flex flex-wrap gap-2 sm:shrink-0">
            <button
              type="button"
              onClick={runNow}
              disabled={checking}
              className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
            >
              {checking ? 'Checking…' : 'Check now'}
            </button>
            <button
              type="button"
              onClick={() => { setAddInitial(EMPTY_FORM); setAdding(true); setEditingId(null) }}
              disabled={atCap || adding}
              className="rounded-lg bg-[#082e50] px-3 py-2 text-sm font-medium text-white disabled:opacity-60"
            >
              Add question
            </button>
          </div>
        )}
      </div>

      {holdAutoReplies && failingChecks > 0 && (
        <output className="block rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
          Automatic replies are being held for review because {failingChecks === 1 ? 'a canary question is' : `${failingChecks} canary questions are`} failing. They start again on their own once every canary passes.
        </output>
      )}

      {canManage ? (
        <div className="flex items-start gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3">
          <input
            id="canary-hold-auto-replies"
            aria-describedby="canary-hold-auto-replies-help"
            type="checkbox"
            checked={holdAutoReplies}
            disabled={savingHold}
            onChange={(e) => changeHold(e.target.checked)}
            className="mt-0.5 h-4 w-4 shrink-0 rounded border-slate-300"
          />
          <div className="min-w-0">
            <label htmlFor="canary-hold-auto-replies" className="block text-sm font-medium text-slate-800">
              Hold automatic replies while a canary question is failing
            </label>
            <p id="canary-hold-auto-replies-help" className="mt-0.5 text-xs text-slate-500">
              Off by default. When on, answers that would have been sent automatically wait for a person to approve them, on every channel, for as long as any canary fails. Answers given on the spot, in AI Chat on your website, Discord&apos;s /ask and the Agent API, aren&apos;t affected.
            </p>
          </div>
        </div>
      ) : (
        holdAutoReplies && (
          <p className="text-xs text-slate-500">Automatic replies are held for review whenever a canary question is failing.</p>
        )
      )}

      {notice && <output className="block rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700">{notice}</output>}
      {canManage && atCap && (
        <p className="text-sm text-slate-500">You have {limit} canary questions, the most a workspace can keep. Delete one to add another.</p>
      )}

      {adding && (
        <CanaryForm
          key={addInitial.question}
          initial={addInitial}
          submitLabel="Add question"
          onCancel={() => setAdding(false)}
          onSubmit={async (values) => {
            const problem = await saveCanary('/api/kb/canaries', 'POST', values)
            if (!problem) {
              setAdding(false)
              await load()
            }
            return problem
          }}
        />
      )}

      {canaries.length === 0 && !adding ? (
        <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-slate-300 bg-white px-6 py-12 text-center">
          <p className="text-sm font-medium text-slate-800">No canary questions yet</p>
          <p className="mt-1 max-w-md text-sm text-slate-500">
            Add a question customers ask, with the fact its answer must contain, like &ldquo;How long do refunds take?&rdquo; must include &ldquo;14 days&rdquo;.
          </p>
          {canManage ? (
            <button type="button" onClick={() => { setAddInitial(EMPTY_FORM); setAdding(true) }} className="mt-4 rounded-lg bg-[#082e50] px-3 py-2 text-sm font-medium text-white">
              Add your first question
            </button>
          ) : (
            <p className="mt-3 text-xs text-slate-400">Owners and admins can add canary questions.</p>
          )}
        </div>
      ) : (
        <ul className="divide-y divide-slate-100 overflow-hidden rounded-xl border border-slate-200 bg-white">
          {canaries.map((c) =>
            editingId === c.id ? (
              <li key={c.id} className="p-3">
                <CanaryForm
                  initial={{
                    question: c.question,
                    mustInclude: c.mustInclude.join('\n'),
                    mustNotInclude: c.mustNotInclude.join('\n'),
                    note: c.note ?? '',
                  }}
                  submitLabel="Save changes"
                  onCancel={() => setEditingId(null)}
                  onSubmit={async (values) => {
                    const problem = await saveCanary(`/api/kb/canaries/${c.id}`, 'PATCH', values)
                    if (!problem) {
                      setEditingId(null)
                      await load()
                    }
                    return problem
                  }}
                />
              </li>
            ) : (
              <li key={c.id} className="px-4 py-3.5">
                <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between sm:gap-3">
                  <div className="min-w-0 flex-1">
                    <p className="break-words text-sm font-medium text-slate-900">{c.question}</p>
                    <p className="mt-1 break-words text-xs text-slate-500">
                      Must include: {c.mustInclude.map((p) => `“${p}”`).join(', ')}
                      {c.mustNotInclude.length > 0 && <> · Must not include: {c.mustNotInclude.map((p) => `“${p}”`).join(', ')}</>}
                    </p>
                    {c.note && <p className="mt-1 break-words text-xs text-slate-400">{c.note}</p>}
                    {c.lastResult && <FailureDetail result={c.lastResult} articles={articles} />}
                  </div>
                  <div className="flex flex-wrap items-center gap-2 sm:shrink-0">
                    <ResultBadge result={c.lastResult} />
                    {canManage && (
                      confirmDeleteId === c.id ? (
                        <>
                          <button type="button" onClick={() => remove(c.id)} className="rounded-md bg-red-600 px-2 py-1 text-xs font-medium text-white">
                            Delete
                          </button>
                          <button type="button" onClick={() => setConfirmDeleteId(null)} className="rounded-md border border-slate-300 px-2 py-1 text-xs font-medium text-slate-700">
                            Keep
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={() => { setEditingId(c.id); setAdding(false) }}
                            className="rounded-md border border-slate-300 px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                            aria-label={`Edit canary question: ${c.question}`}
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(c.id)}
                            className="rounded-md border border-slate-300 px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                            aria-label={`Delete canary question: ${c.question}`}
                          >
                            Delete
                          </button>
                        </>
                      )
                    )}
                  </div>
                </div>
              </li>
            )
          )}
        </ul>
      )}
    </div>
  )
}
