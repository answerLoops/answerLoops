import { and, desc, eq, sql } from 'drizzle-orm'
import { getDb } from '@/lib/db/drizzle'
import { githubRepos, tickets } from '@/lib/db/schema'
import { githubTicketPullRequests } from '@/lib/db/schema-github-activity'

type PullRequestValues = typeof githubTicketPullRequests.$inferInsert

export async function saveGitHubTicketPullRequest(values: PullRequestValues) {
  await getDb().insert(githubTicketPullRequests).values(values).onConflictDoUpdate({
    target: [githubTicketPullRequests.ticketId, githubTicketPullRequests.githubRepoId, githubTicketPullRequests.pullNumber],
    set: {
      title: values.title,
      state: values.state,
      relationship: values.relationship === 'fixes' ? 'fixes' : githubTicketPullRequests.relationship,
      updatedAt: values.updatedAt,
    },
    setWhere: sql`${githubTicketPullRequests.updatedAt} <= excluded.updated_at`,
  })
}

export async function findGitHubPullRequestTickets(repoId: number, pullNumber: number, orgId: number) {
  return getDb().select({
    ticketId: githubTicketPullRequests.ticketId,
    relationship: githubTicketPullRequests.relationship,
  })
    .from(githubTicketPullRequests)
    .innerJoin(tickets, eq(tickets.id, githubTicketPullRequests.ticketId))
    .where(and(
      eq(githubTicketPullRequests.githubRepoId, repoId),
      eq(githubTicketPullRequests.pullNumber, pullNumber),
      eq(tickets.orgId, orgId),
    ))
}

export async function getGitHubTicketPullRequests(ticketId: number, orgId: number) {
  return getDb().select({
    owner: githubRepos.owner,
    repo: githubRepos.repo,
    number: githubTicketPullRequests.pullNumber,
    title: githubTicketPullRequests.title,
    state: githubTicketPullRequests.state,
    relationship: githubTicketPullRequests.relationship,
  })
    .from(githubTicketPullRequests)
    .innerJoin(githubRepos, eq(githubRepos.id, githubTicketPullRequests.githubRepoId))
    .where(and(eq(githubTicketPullRequests.ticketId, ticketId), eq(githubRepos.orgId, orgId)))
    .orderBy(desc(githubTicketPullRequests.updatedAt), githubTicketPullRequests.pullNumber)
}
