'use client'

import { useCallback, useEffect, useState } from 'react'
import { parseReadiness, type KnowledgeReadiness } from '@/lib/kb/readiness'

const POLL_MS = 2500
const RETRY_MS = 5000
// The step can't be used while the first check is on its way, so a slow one stops holding it up.
const CHECK_MS = 5000
// A check that hasn't answered by now counts as failed.
const READ_TIMEOUT_MS = 15_000

/**
 * What the workspace's knowledge base already holds, read from the server each
 * time a step that shows it opens, re-read while an import is running, and
 * tried again after a read that fails. `step` is null on steps that don't need
 * it. Until a read succeeds the wizard stays as it is for an empty workspace.
 * Call `importQueued` after starting an import, so it is shown and followed.
 */
export function useKnowledgeReadiness(step: string | null): {
  readiness: KnowledgeReadiness | null
  checking: boolean
  importQueued: () => void
} {
  const [readiness, setReadiness] = useState<KnowledgeReadiness | null>(null)
  const [checked, setChecked] = useState(false)
  const [queued, setQueued] = useState(0)

  const importQueued = useCallback(() => {
    // Shown right away; the read this starts fills in the source and progress.
    setReadiness((now) => (now?.state === 'ready' ? now : { state: 'importing', source: null, progress: 0, total: 0 }))
    setQueued((n) => n + 1)
  }, [])

  useEffect(() => {
    if (!step) return
    let stopped = false
    let request: AbortController | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    let timeout: ReturnType<typeof setTimeout> | undefined

    const read = async () => {
      const current = new AbortController()
      request = current
      timeout = setTimeout(() => current.abort(), READ_TIMEOUT_MS)
      let next: KnowledgeReadiness | null = null
      try {
        const res = await fetch('/api/kb/readiness', { signal: current.signal, cache: 'no-store' })
        if (res.ok) next = parseReadiness(await res.json())
      } catch {
        // Handled below: no answer is not the same as an empty knowledge base.
      }
      clearTimeout(timeout)
      if (stopped) return
      // A failed read keeps what was last shown.
      if (next) setReadiness(next)
      setChecked(true)
      if (!next) timer = setTimeout(read, RETRY_MS)
      else if (next.state === 'importing') timer = setTimeout(read, POLL_MS)
    }

    const giveUp = setTimeout(() => setChecked(true), CHECK_MS)
    void read()
    return () => {
      stopped = true
      request?.abort()
      clearTimeout(giveUp)
      clearTimeout(timer)
      clearTimeout(timeout)
    }
  }, [step, queued])

  return { readiness, checking: step !== null && !checked, importQueued }
}
