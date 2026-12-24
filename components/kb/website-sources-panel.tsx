'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { WebsiteSources, type WebsiteSource } from './website-sources'

const POLL_INTERVAL_MS = 3_000

function importing(site: WebsiteSource) {
  return site.job?.status === 'queued' || site.job?.status === 'running'
}

function contentChanged(previous: WebsiteSource[], next: WebsiteSource[]) {
  const nextById = new Map(next.map((site) => [site.id, site]))
  return previous.some((site) => {
    const current = nextById.get(site.id)
    return !current || current.articleCount !== site.articleCount || (importing(site) && !importing(current))
  }) || next.some((site) => site.articleCount > 0 && !previous.some(({ id }) => id === site.id))
}

/**
 * The workspace's imported websites. `refreshKey` changes when something outside
 * the panel has queued an import, so the new site shows up without a reload.
 */
export function WebsiteSourcesPanel({ onContentChanged, refreshKey = 0 }: { onContentChanged: () => void; refreshKey?: number }) {
  const [sites, setSites] = useState<WebsiteSource[]>([])
  const [canManage, setCanManage] = useState(false)
  const [error, setError] = useState(false)
  const latest = useRef<WebsiteSource[] | null>(null)
  const request = useRef<AbortController | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const notifyContentChanged = useRef(onContentChanged)

  useEffect(() => { notifyContentChanged.current = onContentChanged }, [onContentChanged])

  const refresh = useCallback(async function refresh() {
    if (timer.current !== null) clearTimeout(timer.current)
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller

    try {
      const response = await fetch('/api/kb/sites', { signal: controller.signal })
      if (!response.ok) throw new Error('Could not load websites')
      const next: WebsiteSource[] = await response.json()
      if (!Array.isArray(next)) throw new Error('Invalid website list')
      if (controller.signal.aborted) return
      const previous = latest.current
      latest.current = next
      setSites(next)
      setCanManage(response.headers?.get('X-KB-Sites-Can-Manage') === 'true')
      setError(false)
      if (previous && contentChanged(previous, next)) notifyContentChanged.current()
    } catch {
      if (!controller.signal.aborted) setError(true)
    } finally {
      if (!controller.signal.aborted && latest.current?.some(importing)) {
        timer.current = setTimeout(() => { void refresh() }, POLL_INTERVAL_MS)
      }
    }
  }, [])

  const firstRefreshKey = useRef(refreshKey)
  useEffect(() => {
    if (refreshKey !== firstRefreshKey.current) void refresh()
  }, [refreshKey, refresh])

  useEffect(() => {
    let mounted = true
    // Let a mount discarded by Strict Mode clean up before issuing a request.
    queueMicrotask(() => { if (mounted) void refresh() })
    return () => {
      mounted = false
      if (timer.current !== null) clearTimeout(timer.current)
      request.current?.abort()
    }
  }, [refresh])

  return (
    <>
      {error && (
        <div className="flex flex-wrap items-center gap-2 text-sm text-slate-600">
          <output>Could not load websites.</output>
          <Button type="button" size="sm" variant="secondary" onClick={() => void refresh()}>Try again</Button>
        </div>
      )}
      <WebsiteSources sites={sites} canManage={canManage} onChanged={refresh} />
    </>
  )
}
