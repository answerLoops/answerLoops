import { useSyncExternalStore } from 'react'

export interface SiteImportJob {
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled'
  phase?: 'finding' | 'reading' | 'adding'
  progress: number
  total: number
  currentItem?: string | null
  notBefore?: string | null
  queuedAt?: string
  syncedCount?: number | null
  detail?: string | null
}

interface SiteImportOutcome {
  ingested: number
  failed: number
  overCap: number
}

function quantity(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`
}

const UTC_DAY_MS = 86_400_000
const LONG_QUEUE_WAIT_MS = 5 * 60_000

function getUtcDay(): number {
  return Math.floor(Date.now() / UTC_DAY_MS)
}

function getServerUtcDay(): null {
  return null
}

function subscribeToUtcDay(onChange: () => void): () => void {
  let timer: ReturnType<typeof setTimeout>

  function scheduleNextMidnight() {
    const now = Date.now()
    const nextMidnight = (Math.floor(now / UTC_DAY_MS) + 1) * UTC_DAY_MS
    timer = setTimeout(() => {
      onChange()
      scheduleNextMidnight()
    }, nextMidnight - now)
  }

  scheduleNextMidnight()
  return () => clearTimeout(timer)
}

function QueuedImportLabel({ notBefore, now }: { notBefore: string; now?: Date }) {
  const currentDay = useSyncExternalStore(subscribeToUtcDay, getUtcDay, getServerUtcDay)
  const referenceDay = now ? Math.floor(now.getTime() / UTC_DAY_MS) : currentDay
  const scheduledDay = Math.floor(Date.parse(notBefore) / UTC_DAY_MS)
  const waiting = referenceDay !== null && scheduledDay > referenceDay
  return waiting ? 'Waiting until tomorrow to read more pages.' : 'Queued…'
}

export function SiteImportProgress({
  job,
  counts,
  now,
}: {
  job: SiteImportJob
  counts: SiteImportOutcome
  now?: Date
}) {
  if (job.status === 'succeeded') {
    return (
      <div role="status" className="space-y-1 text-sm text-slate-600">
        <p>Imported {quantity(job.syncedCount ?? 0, 'article')} from {quantity(counts.ingested, 'page')}.</p>
        {counts.failed > 0 && <p>{quantity(counts.failed, 'page')} could not be read.</p>}
        {counts.overCap > 0 && <p>{quantity(counts.overCap, 'page')} did not fit because the knowledge base is full.</p>}
      </div>
    )
  }

  if (job.status === 'failed') {
    return <p role="status" className="break-words text-sm text-red-700">{job.detail || 'Website import failed.'}</p>
  }

  const total = Math.max(0, job.total)
  const done = Math.max(0, Math.min(job.progress, total))
  const phase = job.phase ?? (total > 0 ? (job.currentItem ? 'adding' : 'reading') : 'finding')
  const phaseLabel = phase === 'adding' ? 'Adding to knowledge base' : 'Reading pages'
  const queuedSince = Date.parse(job.notBefore ?? job.queuedAt ?? '')
  const delayed = job.status === 'queued' && (now?.getTime() ?? Date.now()) - queuedSince >= LONG_QUEUE_WAIT_MS
  const working = job.status === 'running' && phase !== 'finding' && total > 0
  let label = 'Finding pages…'

  if (job.status === 'cancelled') label = 'Stopped'
  else if (job.status === 'queued') label = 'Queued…'
  else if (working) {
    label = `${phaseLabel} · ${done} of ${total}`
    if (phase === 'adding' && job.currentItem) label += ` · ${job.currentItem}`
  }

  return (
    <div role="status" className="min-w-0 space-y-1 text-sm text-slate-600">
      <p className="[overflow-wrap:anywhere]">
        {job.status === 'queued' && job.notBefore ? <QueuedImportLabel notBefore={job.notBefore} now={now} /> : label}
      </p>
      {delayed && (
        <p>This import is taking longer than expected to start. You can leave it queued and import a single page to start testing.</p>
      )}
      {working && <progress className="block h-2 w-full accent-brand-600" value={done} max={total} aria-label={phaseLabel} />}
    </div>
  )
}
