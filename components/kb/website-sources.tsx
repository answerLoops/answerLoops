'use client'

import { useId, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Modal } from '@/components/ui/modal'
import { SiteImportProgress, type SiteImportJob } from './site-import-progress'

export interface WebsiteSource {
  id: number
  rootUrl: string
  pathPrefix: string
  status: 'active' | 'deleting'
  pagesFound: number
  counts: {
    ingested: number
    failed: number
    pending: number
    overCap: number
    skipped: number
  }
  articleCount: number
  job: SiteImportJob | null
  failedPages?: { url: string; title?: string | null; lastError?: string | null }[]
}

type SiteAction = 'cancel' | 'retry' | 'delete'
const FAILED_PAGES_SHOWN = 20

function websiteAddress(site: WebsiteSource): string {
  try {
    return new URL(site.rootUrl).origin + site.pathPrefix
  } catch {
    return site.rootUrl
  }
}

function WebsiteRow({
  site,
  canManage,
  actions,
  onChanged,
}: {
  site: WebsiteSource
  canManage: boolean
  actions: readonly SiteAction[]
  onChanged: () => void | Promise<void>
}) {
  const requested = useRef(false)
  const [pending, setPending] = useState<SiteAction | null>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [deleteRequested, setDeleteRequested] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const deleting = site.status === 'deleting' || deleteRequested
  const active = site.job?.status === 'queued' || site.job?.status === 'running'
  const failedPages = (site.failedPages ?? []).slice(0, FAILED_PAGES_SHOWN)
  const remainingFailures = Math.max(0, site.counts.failed - failedPages.length)

  async function submit(action: SiteAction) {
    if (!canManage || !actions.includes(action) || deleting || requested.current) return
    requested.current = true
    setPending(action)
    setError(null)

    try {
      const path = `/api/kb/sites/${site.id}`
      const response = action === 'delete'
        ? await fetch(path, { method: 'DELETE' })
        : await fetch(`${path}/${action}`, { method: 'POST' })

      if (!response.ok) {
        const body: { error?: unknown } = await response.json().catch(() => ({}))
        setError(typeof body?.error === 'string' && body.error ? body.error : 'Could not update this website. Try again.')
        return
      }

      if (action === 'delete') {
        setDeleteRequested(true)
        setConfirmDelete(false)
      }

      try {
        await onChanged()
      } catch {
        setError('The request was accepted. Could not refresh websites.')
      }
    } catch {
      setError('Could not update this website. Try again.')
    } finally {
      setPending(null)
      requested.current = false
    }
  }

  function closeConfirmation() {
    if (requested.current) return
    setConfirmDelete(false)
    setError(null)
  }

  return (
    <li className="min-w-0 space-y-3 px-4 py-4 sm:px-5">
      <div className="flex min-w-0 flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-start sm:justify-between">
        <div className="min-w-0 space-y-1">
          <h3 className="text-sm font-medium text-slate-900 [overflow-wrap:anywhere]">{websiteAddress(site)}</h3>
          <p className="text-xs text-slate-500">
            {site.pagesFound} pages · {site.counts.ingested} imported · {site.counts.failed} failed · {site.counts.pending} waiting
          </p>
        </div>

        {canManage && !deleting && (
          <div className="flex flex-wrap gap-2">
            {active && actions.includes('cancel') && <Button size="sm" variant="secondary" type="button" disabled={pending !== null} onClick={() => void submit('cancel')}>Stop</Button>}
            {!active && site.counts.failed > 0 && actions.includes('retry') && <Button size="sm" variant="secondary" type="button" disabled={pending !== null} onClick={() => void submit('retry')}>Retry failed</Button>}
            {actions.includes('delete') && <Button
              size="sm"
              variant="ghost"
              type="button"
              disabled={pending !== null}
              onClick={() => { setError(null); setConfirmDelete(true) }}
            >
              Delete site
            </Button>}
          </div>
        )}
      </div>

      {deleting ? <p role="status" className="text-sm text-slate-600">Deleting…</p> : site.job && (
        <SiteImportProgress job={site.job} counts={site.counts} />
      )}
      {failedPages.length > 0 && !deleting && (
        <details className="text-sm text-slate-600">
          <summary className="cursor-pointer">Failed pages</summary>
          <ul className="mt-2 space-y-2 pl-4">
            {failedPages.map((page) => (
              <li key={page.url} className="[overflow-wrap:anywhere]">
                <span className="font-medium">{page.title || page.url}</span>
                {page.lastError && <p className="text-xs text-slate-500">{page.lastError}</p>}
              </li>
            ))}
            {remainingFailures > 0 && <li className="text-xs text-slate-500">and {remainingFailures} more</li>}
          </ul>
        </details>
      )}
      {error && !confirmDelete && <p role="alert" className="text-sm text-red-700 [overflow-wrap:anywhere]">{error}</p>}

      <Modal open={confirmDelete && canManage && !deleting} title="Delete site" onClose={closeConfirmation}>
        <div className="space-y-4">
          <p className="text-sm text-slate-700">
            Delete this site and its {site.articleCount} {site.articleCount === 1 ? 'article' : 'articles'}?
          </p>
          {error && <p role="alert" className="text-sm text-red-700 [overflow-wrap:anywhere]">{error}</p>}
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="secondary" type="button" disabled={pending !== null} onClick={closeConfirmation}>Cancel</Button>
            <Button variant="danger" type="button" disabled={pending !== null} onClick={() => void submit('delete')}>
              {pending === 'delete' ? 'Deleting…' : 'Delete site'}
            </Button>
          </div>
        </div>
      </Modal>
    </li>
  )
}

export function WebsiteSources({
  sites,
  canManage,
  actions = ['cancel', 'retry', 'delete'],
  onChanged,
}: {
  sites: WebsiteSource[]
  canManage: boolean
  actions?: readonly SiteAction[]
  onChanged: () => void | Promise<void>
}) {
  const title = useId()
  if (sites.length === 0) return null

  return (
    <section aria-labelledby={title} className="min-w-0 rounded-lg border border-slate-200 bg-white">
      <h2 id={title} className="border-b border-slate-100 px-4 py-3 text-sm font-semibold text-slate-900 sm:px-5">Websites</h2>
      <ul className="divide-y divide-slate-100">
        {sites.map((site) => <WebsiteRow key={site.id} site={site} canManage={canManage} actions={actions} onChanged={onChanged} />)}
      </ul>
    </section>
  )
}
