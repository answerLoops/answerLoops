'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { Button } from '@/components/ui/button'
import { ARTICLE_USAGE_RETENTION_DAYS, COVERAGE_MAX_ARTICLES, ARTICLE_USAGE_WINDOW_DAYS, type Coverage, type CoverageGroup, type CoverageStatus } from '@/lib/kb/coverage'
import type { ArticleUsage } from '@/lib/db/queries/kb-usage'
import type { KBSearchResult } from '@/types'
import { WIDGET_CONTEXT_ARTICLES } from '@/lib/widget/context-size'
import { isWidgetAnswerScope, type WidgetAnswerScope } from '@/lib/widget/answer-scope'

type CoverageResponse = Coverage & {
  articleUsage?: ArticleUsage[]
  articleUsageAvailable?: boolean
  // The widget's setting for questions no article covers; null when it could not be read.
  widgetAnswerScope?: WidgetAnswerScope | null
}

// What a visitor gets for a question no article covers, under each setting
// (AI Chat → What AI Chat answers from).
const UNCOVERED: Record<WidgetAnswerScope, { label: string; summary: string; testResult: string }> = {
  'knowledge-base-only': {
    label: "Says it doesn't know and offers ways to get help",
    summary:
      "it tells the visitor it doesn't have that information and shows the contact details from your articles, or suggests contacting you directly if they list none.",
    testResult:
      "The assistant would say it doesn't have that information and offer the contact details from your articles. Add or edit an article to cover it.",
  },
  general: {
    label: 'Answers from general knowledge',
    summary: 'it answers from general knowledge instead, and that answer can be wrong.',
    testResult: 'The assistant would answer this from general knowledge, which can be wrong. Add or edit an article to cover it.',
  },
}

const UNCOVERED_UNKNOWN_RESULT =
  "The assistant would answer this from general knowledge, which can be wrong, or say it doesn't know if AI Chat answers only from your knowledge base. Add or edit an article to cover it."

const AI_CHAT_SETTINGS_HREF = '/ai-chat'

function UncoveredMode({ scope }: { scope: WidgetAnswerScope }) {
  return (
    <div className="flex flex-col gap-1 rounded-2xl border border-slate-200/80 bg-white px-4 py-3 shadow-sm sm:flex-row sm:items-center sm:justify-between sm:gap-3">
      <div className="min-w-0">
        <p className="text-xs text-slate-500">When no article covers a question, AI Chat</p>
        <p className="break-words text-sm font-semibold text-slate-900" data-testid="coverage-uncovered-mode">
          {UNCOVERED[scope].label}
        </p>
      </div>
      <Link href={AI_CHAT_SETTINGS_HREF} className="shrink-0 text-xs font-medium text-brand-600 hover:underline">
        Change in AI Chat →
      </Link>
    </div>
  )
}

const STATUS_BADGE: Record<Exclude<CoverageStatus, 'live'>, { label: string; hint: string; className: string }> = {
  unpublished: {
    label: 'Unpublished',
    hint: 'Kept private: the assistant does not use it unless you publish it',
    className: 'bg-slate-100 text-slate-600',
  },
  not_searchable: {
    label: 'Not searchable',
    hint: 'Has no search embedding, so the assistant can never find it. Re-import it to fix.',
    className: 'bg-red-100 text-red-700',
  },
}

function StatCard({ label, value, tone }: { label: string; value: number; tone: 'good' | 'warn' | 'bad' | 'neutral' }) {
  const tones = {
    good: 'text-emerald-700',
    warn: 'text-amber-700',
    bad: 'text-red-700',
    neutral: 'text-slate-900',
  }
  return (
    <div className="rounded-2xl border border-slate-200/80 bg-white p-4 shadow-sm">
      <p className={`text-2xl font-semibold tabular-nums ${tones[tone]}`}>{value}</p>
      <p className="mt-0.5 text-xs text-slate-500">{label}</p>
    </div>
  )
}

function GroupBlock({ group, articleUsageById, articleUsageAvailable }: { group: CoverageGroup; articleUsageById: Map<number, ArticleUsage>; articleUsageAvailable: boolean }) {
  const hidden = group.total - group.live
  return (
    <details className="group rounded-2xl border border-slate-200/80 bg-white shadow-sm">
      <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3">
        <svg
          className="h-3.5 w-3.5 shrink-0 text-slate-400 transition-transform group-open:rotate-90"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={2.5}
          aria-hidden="true"
        >
          <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
        </svg>
        <span className="min-w-0 flex-1 break-words text-sm font-semibold text-slate-900">{group.label}</span>
        {group.sourceType && (
          <span className="shrink-0 text-[0.625rem] font-bold uppercase tracking-wide text-slate-400">{group.sourceType}</span>
        )}
        <span className="shrink-0 text-xs text-slate-500">
          {group.live} live
          {hidden > 0 && <span className="text-slate-400"> · {hidden} not used</span>}
        </span>
      </summary>
      <ul className="divide-y divide-slate-100 border-t border-slate-100">
        {group.items.map((item) => (
          <li key={item.id} className="flex flex-col gap-1 px-4 py-2 pl-10 sm:flex-row sm:items-start sm:justify-between">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <span className="min-w-0 break-words text-sm text-slate-700">{item.title}</span>
              {item.status !== 'live' && (
                <span
                  title={STATUS_BADGE[item.status].hint}
                  className={`shrink-0 rounded px-1.5 py-0.5 text-[0.625rem] font-medium ${STATUS_BADGE[item.status].className}`}
                >
                  {STATUS_BADGE[item.status].label}
                </span>
              )}
            </div>
            <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1 text-xs text-slate-500">
              <span className="font-medium text-slate-700">Supplied as context</span>
              <span className="tabular-nums">
                {articleUsageAvailable
                  ? `Recorded (up to ${ARTICLE_USAGE_RETENTION_DAYS} days): ${articleUsageById.get(item.id)?.total ?? 0} · Last ${ARTICLE_USAGE_WINDOW_DAYS} days: ${articleUsageById.get(item.id)?.recent ?? 0}`
                  : 'Usage unavailable'}
              </span>
            </div>
          </li>
        ))}
      </ul>
    </details>
  )
}

type TestResult =
  | { kind: 'covered'; matches: KBSearchResult[] }
  | { kind: 'close'; matches: KBSearchResult[] }
  | { kind: 'not_covered' }
  | { kind: 'degraded' }
  | { kind: 'error'; message: string }

function QuestionTester({ scope }: { scope: WidgetAnswerScope | null }) {
  const [question, setQuestion] = useState('')
  const [testing, setTesting] = useState(false)
  const [result, setResult] = useState<TestResult | null>(null)

  async function run(e: React.FormEvent) {
    e.preventDefault()
    const q = question.trim()
    if (!q) return
    setTesting(true)
    setResult(null)
    try {
      // The website widget's own lookup, so this shows what the assistant sees.
      const res = await fetch(`/api/kb/search?q=${encodeURIComponent(q)}&for=widget`)
      const data = (await res.json()) as { results?: KBSearchResult[]; matched?: boolean; degraded?: boolean; error?: string }
      if (!res.ok || data.error) {
        setResult({ kind: 'error', message: data.error ?? 'The test could not run.' })
      } else if (data.degraded) {
        // Keyword fallback is not what the widget does, so a hit here proves
        // nothing about the assistant — don't present it as coverage.
        setResult({ kind: 'degraded' })
      } else {
        const matches = (data.results ?? []).slice(0, WIDGET_CONTEXT_ARTICLES)
        if (matches.length === 0) setResult({ kind: 'not_covered' })
        else setResult(data.matched ? { kind: 'covered', matches } : { kind: 'close', matches })
      }
    } catch {
      setResult({ kind: 'error', message: 'The test could not run. Check your AI provider in Settings.' })
    } finally {
      setTesting(false)
    }
  }

  return (
    <section className="rounded-2xl border border-slate-200/80 bg-white p-4 shadow-sm" aria-labelledby="coverage-tester">
      <h2 id="coverage-tester" className="text-sm font-semibold text-slate-900">Try a customer question</h2>
      <p className="mt-0.5 text-xs text-slate-500">
        Runs the same lookup AI Chat uses and shows which articles it would draw on.
      </p>
      <form onSubmit={run} className="mt-3 flex flex-wrap items-center gap-2">
        <input
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          placeholder="e.g. How do I reset my password?"
          aria-label="Customer question to test"
          className="w-full rounded-md border border-gray-200 px-3 py-2 text-sm sm:w-auto sm:flex-1"
        />
        <Button type="submit" size="sm" disabled={testing || !question.trim()}>
          {testing ? 'Checking…' : 'Check'}
        </Button>
      </form>

      {result?.kind === 'covered' && (
        <div className="mt-3 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2" role="status">
          <p className="text-xs font-medium text-emerald-800">
            Covered — the assistant would answer from {result.matches.length} article{result.matches.length === 1 ? '' : 's'}:
          </p>
          <ul className="mt-1.5 space-y-1">
            {result.matches.map((m) => (
              <li key={m.id} className="flex items-start gap-2 text-xs text-emerald-900">
                <span className="min-w-0 flex-1 break-words">{m.question}</span>
                <span className="shrink-0 tabular-nums text-emerald-700">{Math.round(m.score * 100)}% match</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {result?.kind === 'close' && (
        <div className="mt-3 rounded-lg border border-sky-200 bg-sky-50 px-3 py-2" role="status">
          <p className="text-xs font-medium text-sky-800">
            Close matches: no article is a strong match, so the assistant is given the closest {result.matches.length === 1 ? 'one' : result.matches.length} and uses them if they answer the question.
          </p>
          <ul className="mt-1.5 space-y-1">
            {result.matches.map((m) => (
              <li key={m.id} className="flex items-start gap-2 text-xs text-sky-900">
                <span className="min-w-0 flex-1 break-words">{m.question}</span>
                <span className="shrink-0 tabular-nums text-sky-700">{Math.round(m.score * 100)}% match</span>
              </li>
            ))}
          </ul>
          <p className="mt-1.5 text-xs text-sky-700">If none of these answers it, add or edit an article so the question finds a strong match.</p>
        </div>
      )}
      {result?.kind === 'not_covered' && (
        <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2" role="status">
          <p className="text-xs font-medium text-amber-800">Not covered — no article is a close enough match.</p>
          <p className="mt-0.5 text-xs text-amber-700">
            {scope ? UNCOVERED[scope].testResult : UNCOVERED_UNKNOWN_RESULT}
          </p>
        </div>
      )}
      {result?.kind === 'degraded' && (
        <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2" role="status">
          <p className="text-xs font-medium text-amber-800">Can&apos;t tell — semantic search is unavailable.</p>
          <p className="mt-0.5 text-xs text-amber-700">
            The embedding step failed, so AI Chat can&apos;t look articles up either.{' '}
            <Link href="/settings" className="font-medium underline">Check your AI provider in Settings →</Link>
          </p>
        </div>
      )}
      {result?.kind === 'error' && (
        <p className="mt-3 text-xs text-red-600" role="alert">{result.message}</p>
      )}
    </section>
  )
}

export function CoverageTab() {
  const [coverage, setCoverage] = useState<CoverageResponse | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    fetch('/api/kb/coverage')
      .then(async (res) => {
        const data = await res.json()
        if (!res.ok) throw new Error(data?.error ?? 'Failed to load')
        if (!cancelled) setCoverage(data as CoverageResponse)
      })
      .catch(() => {
        if (!cancelled) setError('Could not load what your assistant knows. Try refreshing.')
      })
    return () => {
      cancelled = true
    }
  }, [])

  if (error) return <p className="text-sm text-red-500" role="alert">{error}</p>
  if (!coverage) return <p className="text-sm text-gray-500">Loading…</p>

  const { summary, groups } = coverage
  const articleUsageAvailable = coverage.articleUsageAvailable !== false
  // The route only ever sends a known scope, but an unrecognised one is shown as unknown rather than crashing the tab.
  const scope = isWidgetAnswerScope(coverage.widgetAnswerScope) ? coverage.widgetAnswerScope : null
  const articleUsageById = new Map<number, ArticleUsage>(
    (coverage.articleUsage ?? []).map((usage): [number, ArticleUsage] => [usage.article_id, usage])
  )

  return (
    <div className="space-y-6">
      <div className="rounded-2xl border border-blue-100 bg-blue-50/60 px-4 py-3">
        <p className="text-sm text-slate-700">
          Your chat assistant answers from the articles listed here. If a question doesn&apos;t match any of them
          closely enough,{' '}
          {scope
            ? UNCOVERED[scope].summary
            : "it answers from general knowledge instead, and that answer can be wrong, unless AI Chat is set to answer only from your knowledge base, in which case it says it doesn't have that."}{' '}
          Anything marked Unpublished (for example internal documents you keep private) or Not searchable is{' '}
          <strong>not</strong> used by the assistant.
        </p>
      </div>

      {scope && <UncoveredMode scope={scope} />}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <StatCard label="Live articles" value={summary.live} tone="good" />
        <StatCard label="Sources" value={summary.sources} tone="neutral" />
        <StatCard label="Unpublished" value={summary.unpublished} tone="neutral" />
        <StatCard label="Not searchable" value={summary.notSearchable} tone={summary.notSearchable > 0 ? 'bad' : 'neutral'} />
      </div>

      <QuestionTester scope={scope} />

      {summary.total === 0 ? (
        <p className="rounded-lg border border-gray-200 bg-gray-50 px-4 py-6 text-center text-sm text-gray-500">
          Nothing here yet, so the assistant has no articles to answer from.{' '}
          <Link href="/kb" className="font-medium text-brand-600 hover:underline">Add sources →</Link>
        </p>
      ) : (
        <div className="space-y-3">
          <p className="text-xs text-slate-500">
            <span className="font-medium text-slate-700">Supplied as context</span> counts answers an article was given to, not answers that quoted it.
          </p>
          {!articleUsageAvailable && (
            <p className="text-xs text-amber-700" role="status">
              Article usage could not be loaded. Refresh to try again; coverage information is still available.
            </p>
          )}
          {groups.map((g) => (
            <GroupBlock key={g.key} group={g} articleUsageById={articleUsageById} articleUsageAvailable={articleUsageAvailable} />
          ))}
          {coverage.truncated && (
            <p className="text-xs text-slate-500">
              Showing the {COVERAGE_MAX_ARTICLES.toLocaleString('en-US')} most recently updated articles. Use the test box above to check a specific question.
            </p>
          )}
        </div>
      )}
    </div>
  )
}
