'use client'

import { useId, useState, useTransition } from 'react'
import { setAutoSyncIntervalAction } from '@/lib/actions/kb-auto-sync'
import { AUTO_SYNC_INTERVAL_DAYS, nextAutoSyncAt } from '@/lib/kb/auto-sync-options'

/**
 * Auto-sync control for one connected source. Notion uses a day interval; a
 * GitHub docs repo is checked hourly and synced when its branch moves. The
 * choice is saved as soon as it changes. Only owners and admins can save it;
 * anyone else sees the server's refusal under the control.
 */
export function AutoSyncSelect({
  kind,
  repoId,
  value,
  lastSynced,
}: {
  kind: 'github_repo' | 'notion'
  repoId?: number
  /** Days between automatic syncs, or null when off. */
  value: number | null
  lastSynced: string | null
}) {
  const id = useId()
  // The page that renders this holds the repo list in its own state, so a save
  // here is not read back from the server: the choice is kept locally, and
  // follows `value` only when a fresh value arrives from outside.
  const [current, setCurrent] = useState<number | null>(value)
  const [seen, setSeen] = useState<number | null>(value)
  if (value !== seen) {
    setSeen(value)
    setCurrent(value)
  }
  const [error, setError] = useState<string | null>(null)
  const [pending, startTransition] = useTransition()
  // Read once, so rendering stays pure and the text does not change under you.
  const [now] = useState(() => Date.now())

  function change(raw: string) {
    const previous = current
    const next = raw === 'off' ? null : Number(raw)
    setCurrent(next)
    setError(null)
    const fd = new FormData()
    fd.set('kind', kind)
    if (repoId !== undefined) fd.set('repoId', String(repoId))
    fd.set('days', raw)
    startTransition(async () => {
      const result = await setAutoSyncIntervalAction(null, fd)
      if (result?.error) {
        setCurrent(previous)
        setError(result.error)
      }
    })
  }

  const next = kind === 'notion' ? nextAutoSyncAt(lastSynced, current, new Date(now)) : null
  const dueNow = next !== null && next.getTime() <= now

  return (
    <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-gray-500">
      <label htmlFor={id} className="font-medium text-gray-600">Auto-sync</label>
      <select
        id={id}
        value={current === null ? 'off' : kind === 'github_repo' ? '5' : String(current)}
        disabled={pending}
        onChange={(e) => change(e.target.value)}
        className="rounded-md border border-gray-200 bg-white px-2 py-1 text-xs text-gray-700 disabled:opacity-60"
      >
        <option value="off">Off</option>
        {kind === 'github_repo' ? (
          <option value="5">On (check hourly)</option>
        ) : (
          AUTO_SYNC_INTERVAL_DAYS.map((days) => (
            <option key={days} value={days}>Every {days} days</option>
          ))
        )}
      </select>
      {kind === 'github_repo' && current !== null && <span>Checks the branch every hour</span>}
      {next && (
        <span>{dueNow ? 'Next sync: within the hour' : `Next sync: ${next.toLocaleDateString()}`}</span>
      )}
      {error && <span role="alert" className="text-red-600">{error}</span>}
    </div>
  )
}
