export interface SiteImportJob {
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled'
  phase?: 'finding' | 'reading' | 'adding'
  progress: number
  total: number
  currentItem?: string | null
  notBefore?: string | null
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

function waitingUntilTomorrow(notBefore: SiteImportJob['notBefore'], now: Date): boolean {
  const startOfTomorrow = new Date(now)
  startOfTomorrow.setUTCHours(24, 0, 0, 0)
  return Boolean(notBefore && Date.parse(notBefore) >= startOfTomorrow.getTime())
}

export function SiteImportProgress({
  job,
  counts,
  now = new Date(),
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
  else if (job.status === 'queued') {
    label = waitingUntilTomorrow(job.notBefore, now) ? 'Waiting until tomorrow to read more pages.' : 'Queued…'
  } else if (working) {
    label = `${phaseLabel} · ${done} of ${total}`
    if (phase === 'adding' && job.currentItem) label += ` · ${job.currentItem}`
  }

  return (
    <div role="status" className="min-w-0 space-y-1 text-sm text-slate-600">
      <p className="[overflow-wrap:anywhere]">{label}</p>
      {working && <progress className="block h-2 w-full accent-brand-600" value={done} max={total} aria-label={phaseLabel} />}
    </div>
  )
}
