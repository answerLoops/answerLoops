'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'

interface CanarySnapshot {
  total: number
  /** Canaries whose latest check passed and still applies. */
  passing: number
  /** Canaries whose latest check failed, and still applies. */
  failing: number
  /** Canaries whose latest check couldn't run, and still applies. Not a failure. */
  couldNotCheck: number
}

interface ApiCanary {
  lastResult: { outcome: 'pass' | 'fail' | 'error'; editedSince: boolean } | null
}

/** Counts from the canary list. Pure, so it is tested directly. */
export function summarizeCanaries(canaries: ApiCanary[]): CanarySnapshot {
  let passing = 0
  let failing = 0
  let couldNotCheck = 0
  for (const c of canaries) {
    const r = c.lastResult
    if (!r || r.editedSince) continue
    if (r.outcome === 'pass') passing++
    else if (r.outcome === 'fail') failing++
    else couldNotCheck++
  }
  return { total: canaries.length, passing, failing, couldNotCheck }
}

/** The line itself, or null when there is nothing worth saying. Pure. */
export function canaryStatusText(s: CanarySnapshot): string | null {
  if (s.total === 0) return null
  if (s.failing > 0) return `${s.failing} of ${s.total} canary question${s.total === 1 ? '' : 's'} ${s.failing === 1 ? 'is' : 'are'} failing`
  if (s.passing === 0 && s.couldNotCheck > 0) {
    return `${s.couldNotCheck} of ${s.total} canary question${s.total === 1 ? '' : 's'} couldn't be checked`
  }
  if (s.passing === 0) return `${s.total} canary question${s.total === 1 ? '' : 's'}, not checked yet`
  return `${s.passing} of ${s.total} canary question${s.total === 1 ? '' : 's'} ${s.passing === 1 ? 'passes' : 'pass'}`
}

/**
 * One line on an integration card saying how the workspace's canary questions
 * did on their latest check, linking to the Canary questions tab. Shows
 * nothing when the workspace has no canaries, or when they can't be loaded.
 * `refreshKey` reloads it, for example after a sync from the card finishes.
 */
export function CanaryStatusLine({ refreshKey = 0, className = '' }: { refreshKey?: number; className?: string }) {
  const [snapshot, setSnapshot] = useState<CanarySnapshot | null>(null)

  useEffect(() => {
    let cancelled = false
    fetch('/api/kb/canaries')
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { canaries?: ApiCanary[] } | null) => {
        if (!cancelled && Array.isArray(data?.canaries)) setSnapshot(summarizeCanaries(data.canaries))
      })
      .catch(() => {})
    return () => { cancelled = true }
  }, [refreshKey])

  const text = snapshot ? canaryStatusText(snapshot) : null
  if (!snapshot || !text) return null
  return (
    <p className={`break-words text-xs ${snapshot.failing > 0 ? 'text-red-700' : 'text-gray-500'} ${className}`}>
      {text}.{' '}
      <Link href="/kb?tab=canaries" className="font-medium text-brand-600 hover:underline">
        {snapshot.failing > 0 ? 'See what changed' : 'View canary questions'}
      </Link>
    </p>
  )
}
