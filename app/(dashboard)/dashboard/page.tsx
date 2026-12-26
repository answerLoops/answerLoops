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

  const firstName = session?.user?.name?.split(' ')[0] ?? 'there'

  return (
    <Page>
      <PageHeader
        title={`Good to see you, ${firstName}`}
        description="Review the conversations that need your team’s attention."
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
