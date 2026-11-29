'use client'

import { useCallback, useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import type { FAQSnapshot } from '@/types'
import { Page, PageHeader } from '@/components/dashboard/page-shell'

interface FAQState {
  live: FAQSnapshot | null
  draft: FAQSnapshot | null
  can_manage: boolean
}

type Busy = 'generating' | 'publishing' | 'discarding' | null

function formatDate(value: string): string {
  return new Date(value).toLocaleDateString()
}

export default function FAQPage() {
  const [state, setState] = useState<FAQState | null>(null)
  const [busy, setBusy] = useState<Busy>(null)
  const [error, setError] = useState<string | null>(null)

  // Reads the FAQ and applies it. Errors are shown, and leave the page with
  // nothing to act on rather than stuck on Loading.
  const load = useCallback(
    () =>
      fetch('/api/faq')
        .then(async (res) => {
          const data = await res.json()
          if (!res.ok) throw new Error(data.error ?? 'Could not load the FAQ.')
          setState(data as FAQState)
        })
        .catch((err: unknown) => {
          setError(err instanceof Error && err.message ? err.message : 'Could not load the FAQ.')
          setState((prev) => prev ?? { live: null, draft: null, can_manage: false })
        }),
    []
  )

  useEffect(() => {
    void load()
  }, [load])

  async function run(kind: Exclude<Busy, null>, request: () => Promise<Response>, failure: string) {
    setBusy(kind)
    setError(null)
    try {
      const res = await request()
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        setError(data.error ?? failure)
      }
      await load()
    } catch {
      setError(failure)
    } finally {
      setBusy(null)
    }
  }

  const generate = () =>
    run('generating', () => fetch('/api/faq/generate', { method: 'POST' }), 'Could not generate a FAQ.')

  const publish = (id: number) =>
    run('publishing', () => fetch(`/api/faq/drafts/${id}/publish`, { method: 'POST' }), 'Could not publish the draft.')

  const discard = (id: number) =>
    run('discarding', () => fetch(`/api/faq/drafts/${id}`, { method: 'DELETE' }), 'Could not discard the draft.')

  const loading = state === null
  const live = state?.live ?? null
  const draft = state?.draft ?? null
  const canManage = state?.can_manage ?? false

  return (
    <Page>
      <PageHeader
        title="FAQ"
        description={live ? `Published ${formatDate(live.published_at ?? live.generated_at)} · ${live.ticket_count} tickets` : undefined}
        actions={
          canManage && (live || draft) ? (
            <Button onClick={generate} disabled={busy !== null} variant="secondary" size="sm">
              {busy === 'generating' ? 'Generating…' : draft ? 'Generate a new draft' : 'Generate draft'}
            </Button>
          ) : undefined
        }
      />

      {error && (
        <p role="alert" className="mb-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 break-words">
          {error}
        </p>
      )}

      {loading && <p className="text-sm text-gray-500">Loading…</p>}

      {draft && (
        <section
          data-testid="faq-draft"
          aria-label="FAQ draft waiting for review"
          className="mb-6 rounded-2xl border border-amber-300 bg-amber-50/40 p-4 sm:p-6"
        >
          <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-gray-900">Draft, not published</h2>
              <p className="mt-1 text-sm text-gray-600">
                Generated {formatDate(draft.generated_at)} from {draft.ticket_count} tickets. It is written by AI from
                what customers sent, so read it before publishing. Until then the published FAQ stays live.
              </p>
            </div>
            {canManage && (
              <div className="flex flex-wrap gap-2">
                <Button onClick={() => publish(draft.id)} disabled={busy !== null} size="sm">
                  {busy === 'publishing' ? 'Publishing…' : 'Publish'}
                </Button>
                <Button onClick={() => discard(draft.id)} disabled={busy !== null} variant="secondary" size="sm">
                  {busy === 'discarding' ? 'Discarding…' : 'Discard'}
                </Button>
              </div>
            )}
          </div>
          <div className="rounded-xl border border-gray-200 bg-white p-4 sm:p-6">
            <pre className="whitespace-pre-wrap break-words text-sm text-gray-800 font-sans leading-relaxed">{draft.content}</pre>
          </div>
        </section>
      )}

      {!loading && !live && !draft && (
        <div className="bg-white rounded-lg border border-gray-200 px-6 py-12 text-center">
          <p className="text-sm text-gray-500 mb-3">No FAQ published yet.</p>
          {canManage ? (
            <Button onClick={generate} disabled={busy !== null} size="sm">
              {busy === 'generating' ? 'Generating…' : 'Generate a draft from this week\'s tickets'}
            </Button>
          ) : (
            <p className="text-sm text-gray-500">An owner or admin can generate one.</p>
          )}
        </div>
      )}

      {live && (
        <section data-testid="faq-live" aria-label="Published FAQ">
          {draft && <h2 className="mb-3 text-sm font-semibold text-gray-900">Published FAQ</h2>}
          <div className="bg-white rounded-2xl border border-gray-200 p-6 prose prose-sm max-w-none sm:p-8">
            <pre className="whitespace-pre-wrap break-words text-sm text-gray-800 font-sans leading-relaxed">{live.content}</pre>
          </div>
        </section>
      )}
    </Page>
  )
}
