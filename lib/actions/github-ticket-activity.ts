'use server'

import { revalidatePath } from 'next/cache'
import { requireOrgAccess } from '@/lib/auth/org'
import { getRepoByOwnerAndName } from '@/lib/db/queries/github'
import { getTicketByOrgTicketNumber } from '@/lib/db/queries/tickets'
import { syncGitHubIssuePullRequests } from '@/lib/github/pull-request-activity'
import { githubReference } from '@/lib/github/reference'
import { logger } from '@/lib/logger'
import { rateLimitShared } from '@/lib/ratelimit'

export async function syncGitHubTicketActivityAction(
  ticketNumber: number,
): Promise<{ ok: true; pullRequests: number; commentsAdded: number } | { ok: false; error: string }> {
  const access = await requireOrgAccess()
  if (!access.ok || !Number.isSafeInteger(ticketNumber) || ticketNumber < 1) {
    return { ok: false, error: 'GitHub activity is unavailable for this ticket.' }
  }

  const ticket = await getTicketByOrgTicketNumber(ticketNumber, access.orgId)
  const issue = ticket?.source_platform === 'github' ? githubReference(ticket) : null
  if (!ticket || issue?.kind !== 'issue') {
    return { ok: false, error: 'GitHub activity is available on tracked GitHub issues.' }
  }

  const repo = await getRepoByOwnerAndName(issue.owner, issue.repo)
  if (repo?.org_id !== access.orgId || (repo.monitored_events !== 'issues' && repo.monitored_events !== 'both')) {
    return { ok: false, error: 'Connect this repository and enable issue tracking to sync its GitHub activity.' }
  }

  const rate = await rateLimitShared(`github-ticket-sync:${access.orgId}`, 12, 60_000)
  if (!rate.ok) return { ok: false, error: 'Too many sync requests. Try again in a minute.' }

  try {
    const result = await syncGitHubIssuePullRequests(repo, issue, ticket.id)
    revalidatePath(`/tickets/${ticketNumber}`)
    revalidatePath('/dashboard')
    revalidatePath('/tickets')
    return { ok: true, ...result }
  } catch (error) {
    logger.warn('GitHub ticket activity sync failed', { ticketId: ticket.id, orgId: access.orgId, error })
    return { ok: false, error: 'Couldn’t finish syncing. Check the repository connection and try again.' }
  }
}
