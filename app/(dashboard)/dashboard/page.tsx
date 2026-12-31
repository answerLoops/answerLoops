import { hasPublishedArticles } from '@/lib/db/queries/kb'
import { getTicketStats, getUnseenActivityTickets } from '@/lib/db/queries/tickets'
import { signActivitySnapshot } from '@/lib/tickets/activity-snapshot'
import { ACTIVITY_PREVIEW_LIMIT, ActivityPanel } from '@/components/dashboard/activity-panel'
import { VIEW_ALL_TICKETS_ID } from '@/components/dashboard/activity-ids'
import { NeedsAttention } from '@/components/dashboard/needs-attention'
import Link from 'next/link'
import { Suspense } from 'react'
import { auth } from '@/auth'
import { DEFAULT_ORG_ID } from '@/lib/db/schema'
import { Page, PageHeader } from '@/components/dashboard/page-shell'
import { MilestonePrompt } from '@/components/dashboard/milestone-prompt'
import { getDeploymentMode } from '@/lib/billing/plans'

export const dynamic = 'force-dynamic'

export default async function DashboardPage() {
  const session = await auth()
  const orgId = session?.orgId ?? DEFAULT_ORG_ID
  const [stats, activity] = await Promise.all([
    getTicketStats(orgId),
    getUnseenActivityTickets(orgId, ACTIVITY_PREVIEW_LIMIT),
  ])

  const isEmpty = stats.total === 0 && activity.total === 0
  const hasKnowledge = isEmpty && await hasPublishedArticles(orgId)

  const firstName = session?.user?.name?.split(' ')[0] ?? 'there'

  return (
    <Page>
      <PageHeader
        title={`Good to see you, ${firstName}`}
        description={isEmpty ? 'Get your workspace ready for its first conversation.' : 'Review the conversations that need your team’s attention.'}
        actions={
          <Link
            id={VIEW_ALL_TICKETS_ID}
            href="/tickets"
            className="rounded-lg bg-[#082e50] px-4 py-2.5 text-sm font-semibold text-white shadow-lg shadow-blue-600/20 transition hover:brightness-110"
          >
            View all tickets
          </Link>
        }
      />

      {isEmpty && (
        <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 sm:p-6">
          <h2 className="text-lg font-semibold text-slate-900">
            {hasKnowledge ? 'Try a question from your docs' : 'Give AI something to answer from'}
          </h2>
          <p className="max-w-xl text-sm text-slate-600">
            {hasKnowledge
              ? 'Open AI Chat and select Preview chat. Ask a question your docs cover, then connect a support channel when you’re ready.'
              : 'Import a help page or write an answer to a common question. If you started a website import, check its progress in the Knowledge Base. Once your content is ready, try a question in AI Chat.'}
          </p>
          <div className="flex flex-wrap items-center gap-x-5 gap-y-3 text-sm font-medium">
            <Link href={hasKnowledge ? '/ai-chat' : '/kb'} className="rounded-lg bg-[#082e50] px-4 py-2 text-white">
              {hasKnowledge ? 'Open AI Chat' : 'Open Knowledge Base'}
            </Link>
            <Link href="/integrations" className="text-slate-700 underline underline-offset-4">View integrations</Link>
          </div>
        </section>
      )}

      <NeedsAttention
        counts={{ pastTarget: stats.pastTarget, pendingDrafts: stats.pendingDrafts, needsReview: stats.needsReview }}
        ticketCount={stats.total}
        newReplyCount={activity.total}
        newReplies={(
          <ActivityPanel
            tickets={activity.tickets}
            total={activity.total}
            channels={activity.channels}
            snapshot={activity.snapshot}
            proof={session?.user?.id && activity.snapshot
              ? signActivitySnapshot(activity.snapshot, orgId, Number(session.user.id))
              : undefined}
          />
        )}
      />

      {/* Self-hosted installs only: an occasional request to star the repository or share feedback. */}
      {getDeploymentMode() === 'self-hosted' && (
        <Suspense fallback={null}>
          <MilestonePrompt />
        </Suspense>
      )}
    </Page>
  )
}
