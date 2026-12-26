import Link from 'next/link'
import type { ReactNode } from 'react'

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
      label: 'Overdue tickets',
      ariaLabel: `${pastTarget} ${pastTarget === 1 ? 'ticket' : 'tickets'} past a reply or resolution target`,
      tone: 'bg-red-50 text-red-700 ring-red-100',
    },
    {
      key: 'drafts',
      count: pendingDrafts,
      href: '/tickets?pendingDraft=1',
      label: 'AI drafts to approve',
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

export function NeedsAttention({
  counts,
  newReplies,
  newReplyCount,
  ticketCount,
}: {
  counts: Counts
  newReplies: ReactNode
  newReplyCount: number
  ticketCount: number
}) {
  const rows = attentionRows(counts)
  const empty = newReplyCount === 0 && rows.length === 0

  return (
    <section
      aria-labelledby="needs-attention-heading"
      className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white"
    >
      <h2 id="needs-attention-heading" className="border-b border-slate-100 bg-slate-50 px-4 py-3.5 text-sm font-semibold text-slate-950 sm:px-5">
        Needs attention
      </h2>
      <ul role={empty ? 'presentation' : undefined} className="divide-y divide-slate-100">
        <li className="empty:hidden">{newReplies}</li>
        {rows.map((row) => (
          <li key={row.key}>
            <Link
              href={row.href}
              aria-label={row.ariaLabel}
              className="group flex min-h-12 items-center gap-3 px-4 py-3 transition-colors hover:bg-slate-50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-blue-600 sm:px-5"
            >
              <span className="min-w-0 flex-1 text-sm font-medium text-slate-800">{row.label}</span>
              <span className={`flex h-7 min-w-7 shrink-0 items-center justify-center rounded-full px-2 text-xs font-semibold tabular-nums ring-1 ${row.tone}`}>
                {row.count}
              </span>
              <span className="text-slate-400 group-hover:text-slate-700" aria-hidden="true">→</span>
            </Link>
          </li>
        ))}
      </ul>
      {empty && (
        <div className="px-4 py-5 sm:px-5">
          <p className="text-sm font-semibold text-slate-800">{ticketCount === 0 ? 'No tickets yet' : 'You’re caught up'}</p>
          <p className="mt-1 text-sm text-slate-600">
            {ticketCount === 0
              ? 'Conversations from connected channels will appear in Tickets.'
              : 'There are no new replies, drafts to approve, flagged tickets, or overdue tickets.'}
          </p>
        </div>
      )}
    </section>
  )
}
