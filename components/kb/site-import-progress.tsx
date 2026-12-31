import { useCallback, useSyncExternalStore } from 'react'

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

type QueueState = 'waiting' | 'queued' | 'delayed'

function getQueueState(at: number, scheduledDay: number, delayedAt: number): QueueState {
  if (at < scheduledDay) return 'waiting'
  return at >= delayedAt ? 'delayed' : 'queued'
}

function getServerQueueState(): QueueState {
  return 'queued'
}

function QueuedImportStatus({ job, now }: { job: SiteImportJob; now?: Date }) {
  const scheduledDay = Math.floor(Date.parse(job.notBefore ?? '') / UTC_DAY_MS) * UTC_DAY_MS
  const delayedAt = Date.parse(job.notBefore ?? job.queuedAt ?? '') + LONG_QUEUE_WAIT_MS
  const getSnapshot = useCallback(() => getQueueState(Date.now(), scheduledDay, delayedAt), [scheduledDay, delayedAt])
  const subscribe = useCallback((notify: () => void) => {
    if (now) return () => {}

    let timer: ReturnType<typeof setTimeout>
    function schedule() {
      const current = Date.now()
      const next = current < scheduledDay ? scheduledDay : delayedAt
      if (next > current) {
        timer = setTimeout(() => {
          notify()
          schedule()
        }, Math.min(next - current, UTC_DAY_MS))
      }
    }

    schedule()
    return () => clearTimeout(timer)
  }, [now, scheduledDay, delayedAt])

  const currentState = useSyncExternalStore(subscribe, getSnapshot, getServerQueueState)
  const state = now ? getQueueState(now.getTime(), scheduledDay, delayedAt) : currentState
  return (
    <>
      <p>{state === 'waiting' ? 'Waiting until tomorrow to read more pages.' : 'Queued…'}</p>
      {state === 'delayed' && (
        <p>This import is taking longer than expected to start. You can leave it queued and import a single page to start testing.</p>
      )}
    </>
  )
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
  const working = job.status === 'running' && phase !== 'finding' && total > 0
  let label = 'Finding pages…'

  if (job.status === 'cancelled') label = 'Stopped'
  else if (working) {
    label = `${phaseLabel} · ${done} of ${total}`
    if (phase === 'adding' && job.currentItem) label += ` · ${job.currentItem}`
  }

  return (
    <div role="status" className="min-w-0 space-y-1 text-sm text-slate-600">
      {job.status === 'queued'
        ? <QueuedImportStatus job={job} now={now} />
        : <p className="[overflow-wrap:anywhere]">{label}</p>}
      {working && <progress className="block h-2 w-full accent-brand-600" value={done} max={total} aria-label={phaseLabel} />}
    </div>
  )
}
