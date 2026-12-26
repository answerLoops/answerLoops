import Link from 'next/link'
import type { Ticket } from '@/types'
import { StatusBadge, CategoryBadge } from '@/components/ui/badge'
import { LocalRelativeTime } from '@/components/ui/local-date'
import { parseAttachmentLines } from '@/lib/slack/attachment-lines'

const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS
const DAY_MS = 24 * HOUR_MS
const FULL_TIMESTAMP_FORMAT = new Intl.DateTimeFormat('en-US', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'UTC',
})

function parseTimestamp(raw?: string): Date | null {
  const trimmed = raw?.trim()
  if (!trimmed) return null
  const normalized =
    /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/.test(trimmed) && !/(Z|[+-]\d{2}(:?\d{2})?)$/i.test(trimmed)
      ? `${trimmed.replace(' ', 'T')}Z`
      : trimmed
  const parsed = new Date(normalized)
  return Number.isNaN(parsed.getTime()) ? null : parsed
}

function formatRelativeAge(elapsedMs: number): string {
  const ms = Math.max(0, elapsedMs)
  const minutes = Math.floor(ms / MINUTE_MS)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'} ago`
  const hours = Math.floor(ms / HOUR_MS)
  if (hours < 24) return `${hours} ${hours === 1 ? 'hour' : 'hours'} ago`
  const days = Math.floor(ms / DAY_MS)
  if (days <= 14) return `${days} ${days === 1 ? 'day' : 'days'} ago`
  const weeks = Math.floor(days / 7)
  return `${weeks} ${weeks === 1 ? 'week' : 'weeks'} ago`
}

function formatOpenedAt(raw: string | undefined, now: Date) {
  const created = parseTimestamp(raw)
  if (!created) return null
  return {
    dateTime: created.toISOString(),
    age: formatRelativeAge(now.getTime() - created.getTime()),
    full: `${FULL_TIMESTAMP_FORMAT.format(created)} UTC`,
  }
}

function getReferenceNow(): Date {
  return new Date()
}

function rowSummary(ticket: Ticket): string {
  if (ticket.ai_summary) return ticket.ai_summary
  const { text, attachments } = parseAttachmentLines(ticket.content)
  return text.slice(0, 80) || `Shared ${attachments.length} attachment${attachments.length === 1 ? '' : 's'}`
}

interface Counts {
  pastTarget: number
  pendingDrafts: number
  needsReview: number
}

/** What a person can act on right now, most urgent first. Zero counts are left out. */
function attentionRows({ pastTarget, pendingDrafts, needsReview }: Counts) {
  return [
    {
      key: 'sla',
      count: pastTarget,
      href: '/tickets?pastTarget=1',
      label: 'Tickets past a reply or resolution target',
      ariaLabel: `${pastTarget} ${pastTarget === 1 ? 'ticket' : 'tickets'} past a reply or resolution target`,
      tone: 'bg-red-50 text-red-700 ring-red-100',
    },
    {
      key: 'drafts',
      count: pendingDrafts,
      href: '/tickets?pendingDraft=1',
      label: 'AI drafts waiting for approval',
      ariaLabel: `${pendingDrafts} ${pendingDrafts === 1 ? 'AI draft' : 'AI drafts'} waiting for approval`,
      tone: 'bg-blue-50 text-blue-700 ring-blue-100',
    },
    {
      key: 'review',
      count: needsReview,
      href: '/tickets?needsReview=1',
      label: 'Tickets flagged for human review',
      ariaLabel: `${needsReview} ${needsReview === 1 ? 'ticket' : 'tickets'} flagged for human review`,
      tone: 'bg-amber-50 text-amber-700 ring-amber-100',
    },
  ].filter((row) => row.count > 0)
}

/**
 * The one place on the dashboard that says what to do next: the counts that
 * need a decision (each opens its filtered ticket list), then the oldest
 * unresolved tickets.
 */
export function NeedsAttention({
  counts,
  openTickets,
  now,
}: {
  counts: Counts
  openTickets: Ticket[]
  now?: Date
}) {
  const referenceNow = now ?? getReferenceNow()
  const rows = attentionRows(counts)
  const empty = rows.length === 0 && openTickets.length === 0

  return (
    <section
      aria-labelledby="needs-attention-heading"
      className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white/90 shadow-[0_16px_45px_rgba(30,64,175,0.06)]"
    >
      <div className="flex items-center justify-between gap-3 border-b border-slate-100 bg-slate-50/70 px-5 py-4">
        <div>
          <h2 id="needs-attention-heading" className="text-sm font-semibold text-slate-950">Needs attention</h2>
          <p className="mt-0.5 text-xs text-slate-500">What your team can act on now</p>
        </div>
        <Link href="/tickets?status=open&sort=oldest" className="shrink-0 whitespace-nowrap text-xs font-medium text-brand-600 hover:text-brand-700">
          View all open →
        </Link>
      </div>

      {empty ? (
        <div className="flex flex-col items-center justify-center py-14 text-center">
          <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-xl bg-green-50">
            <svg className="h-6 w-6 text-green-500" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" /><polyline points="22 4 12 14.01 9 11.01" />
            </svg>
          </div>
          <p className="text-sm font-medium text-gray-700">All caught up!</p>
          <p className="mt-1 text-xs text-gray-400">Nothing needs your attention right now.</p>
        </div>
      ) : (
        <>
          {rows.length > 0 && (
            <ul className="divide-y divide-slate-100 border-b border-slate-100">
              {rows.map((row) => (
                <li key={row.key}>
                  <Link
                    href={row.href}
                    aria-label={row.ariaLabel}
                    className="group flex items-center gap-3 px-5 py-3 transition-colors hover:bg-slate-50/70"
                  >
                    <span className={`flex h-7 min-w-7 items-center justify-center rounded-full px-2 text-xs font-semibold tabular-nums ring-1 ${row.tone}`}>
                      {row.count}
                    </span>
                    <span className="min-w-0 flex-1 text-sm text-slate-800 group-hover:text-slate-950">{row.label}</span>
                    <span className="text-slate-300 group-hover:text-slate-500" aria-hidden="true">→</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}

          {openTickets.length > 0 && (
            <>
              <p className="bg-slate-50/50 px-5 py-2 text-[0.6875rem] font-semibold uppercase tracking-wide text-slate-400">
                Oldest open tickets
              </p>
              <ul className="divide-y divide-gray-50">
                {openTickets.map((ticket) => {
                  const opened = formatOpenedAt(ticket.created_at, referenceNow)
                  return (
                    <li key={ticket.id}>
                      <Link href={`/tickets/${ticket.org_ticket_number}`} className="group flex items-center gap-3 px-5 py-3.5 transition-colors hover:bg-gray-50/70">
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-medium text-slate-800 group-hover:text-slate-950">{rowSummary(ticket)}</p>
                          <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-slate-400">
                            <span className="max-w-full truncate">{ticket.source_author_name ?? 'Unknown'}</span>
                            <span aria-hidden="true">·</span>
                            <span>#{ticket.org_ticket_number}</span>
                            {opened && (
                              <>
                                <span aria-hidden="true">·</span>
                                <LocalRelativeTime
                                  iso={opened.dateTime}
                                  label={`Opened ${opened.age}`}
                                  fallback={opened.full}
                                />
                              </>
                            )}
                          </p>
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          {ticket.category && <CategoryBadge category={ticket.category} />}
                          <StatusBadge status={ticket.status} />
                        </div>
                      </Link>
                    </li>
                  )
                })}
              </ul>
            </>
          )}
        </>
      )}
    </section>
  )
}
