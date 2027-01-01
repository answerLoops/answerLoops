'use client'

import { useEffect, useState } from 'react'
import { parseReadiness, type KnowledgeReadiness } from '@/lib/kb/readiness'

const POLL_MS = 2500
// The step can't be used while the first check is on its way, so a slow one stops holding it up.
const CHECK_MS = 5000

/**
 * What the workspace's knowledge base already holds, read from the server each
 * time a step that shows it opens and re-read while an import is running.
 * `step` is null on steps that don't need it. A read that fails leaves the
 * wizard as it is for an empty workspace, and never stands in the way.
 */
export function useKnowledgeReadiness(step: string | null): { readiness: KnowledgeReadiness | null; checking: boolean } {
  const [readiness, setReadiness] = useState<KnowledgeReadiness | null>(null)
  const [checked, setChecked] = useState(false)

  useEffect(() => {
    if (!step) return
    const abort = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    let last: KnowledgeReadiness | null = null

    const read = async () => {
      let next: KnowledgeReadiness | null = null
      try {
        const res = await fetch('/api/kb/readiness', { signal: abort.signal, cache: 'no-store' })
        if (res.ok) next = parseReadiness(await res.json())
      } catch {
        // Handled below: no answer is not the same as an empty knowledge base.
      }
      if (abort.signal.aborted) return
      // One missed poll keeps what was last shown.
      if (next) {
        last = next
        setReadiness(next)
      }
      setChecked(true)
      if (last?.state === 'importing') timer = setTimeout(read, POLL_MS)
    }

    const giveUp = setTimeout(() => setChecked(true), CHECK_MS)
    void read()
    return () => {
      abort.abort()
      clearTimeout(giveUp)
      clearTimeout(timer)
    }
  }, [step])

  return { readiness, checking: step !== null && !checked }
}
