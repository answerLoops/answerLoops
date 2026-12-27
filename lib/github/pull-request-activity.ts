import { findGitHubPullRequestTickets, saveGitHubTicketPullRequest } from '@/lib/db/queries/github-ticket-pull-requests'
import { getTicketByThreadId, recordCustomerReply, recordThreadContext } from '@/lib/db/queries/tickets'
import { getInstallationOctokitById } from '@/lib/github/app'
import {
  githubPullCommentSource,
  referencedGithubIssues,
  type PullRequestRelationship,
} from '@/lib/github/pull-request-reference'
import type { GithubReference } from '@/lib/github/reference'
import { githubThreadId } from '@/lib/ingest/thread-keys'
import type { GitHubRepo } from '@/types'

export interface GithubPull {
  number: number
  title: string
  body: string | null
  state: string
  merged?: boolean
  merged_at?: string | null
  updated_at: string
}

export interface GithubPullComment {
  id: number
  body?: string | null
  author_association?: string
  created_at?: string
  user?: { login: string; type?: string } | null
}

type PullCommentKind = Parameters<typeof githubPullCommentSource>[1]

const MAINTAINER_ASSOCIATIONS = new Set(['OWNER', 'MEMBER', 'COLLABORATOR'])

export function isGithubMaintainer(association?: string) {
  return !!association && MAINTAINER_ASSOCIATIONS.has(association)
}

function issueTrackingEnabled(repo: GitHubRepo) {
  return repo.monitored_events === 'issues' || repo.monitored_events === 'both'
}

function pullRecord(repo: GitHubRepo, pull: GithubPull) {
  return {
    githubRepoId: repo.id,
    pullNumber: pull.number,
    title: pull.title,
    state: pull.merged || pull.merged_at ? 'merged' as const : pull.state === 'closed' ? 'closed' as const : 'open' as const,
    updatedAt: pull.updated_at,
  }
}

export async function linkGithubPullRequest(repo: GitHubRepo, pull: GithubPull) {
  if (!issueTrackingEnabled(repo) || !Number.isInteger(pull.number) || pull.number <= 0 ||
      typeof pull.title !== 'string' || !Number.isFinite(Date.parse(pull.updated_at))) return []

  const links = await findGitHubPullRequestTickets(repo.id, pull.number, repo.org_id)
  const byTicket = new Map(links.map(({ ticketId, relationship }) => [ticketId, relationship]))
  const issues = referencedGithubIssues(pull.body ?? '', { owner: repo.owner, repo: repo.repo, number: pull.number })

  for (const [issueNumber, relationship] of issues) {
    const threadId = githubThreadId(repo.owner, repo.repo, 'issue', issueNumber)
    const ticket = await getTicketByThreadId(threadId, repo.org_id, 'github')
    if (ticket && (relationship === 'fixes' || !byTicket.has(ticket.id))) {
      byTicket.set(ticket.id, relationship)
    }
  }
  await Promise.all([...byTicket].map(([ticketId, relationship]) =>
    saveGitHubTicketPullRequest({ ticketId, relationship, ...pullRecord(repo, pull) })
  ))
  return [...byTicket.keys()]
}

function timestamp(value?: string) {
  return value && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : undefined
}

async function storePullComment(
  repo: GitHubRepo,
  ticketId: number,
  pullNumber: number,
  comment: GithubPullComment,
  kind: PullCommentKind,
) {
  if (!comment.user?.login || comment.user.type === 'Bot' || !comment.body?.trim() ||
      !Number.isSafeInteger(comment.id) || comment.id <= 0) return false

  const input = {
    authorName: comment.user.login,
    messageId: githubPullCommentSource({ owner: repo.owner, repo: repo.repo, number: pullNumber }, kind, comment.id),
    occurredAt: timestamp(comment.created_at),
  }
  return isGithubMaintainer(comment.author_association)
    ? recordThreadContext(ticketId, comment.body, input)
    : (await recordCustomerReply(ticketId, comment.body, input)) === true
}

export async function handleGithubPullComment(
  repo: GitHubRepo,
  pullNumber: number,
  comment: GithubPullComment,
  kind: PullCommentKind,
  pull?: GithubPull,
) {
  if (!issueTrackingEnabled(repo) || !Number.isInteger(pullNumber) || pullNumber <= 0 ||
      !comment.user?.login || comment.user.type === 'Bot' || !comment.body?.trim()) return false

  const known = await findGitHubPullRequestTickets(repo.id, pullNumber, repo.org_id)
  let ticketIds = known.map(({ ticketId }) => ticketId)
  if (ticketIds.length === 0) {
    if (!pull) {
      const client = await getInstallationOctokitById(repo.installation_id)
      try {
        const result = await client.rest.pulls.get({ owner: repo.owner, repo: repo.repo, pull_number: pullNumber })
        pull = result.data
      } catch (error) {
        if (error && 'status' in Object(error) && [403, 404].includes(Number((error as { status: number }).status))) return false
        throw error
      }
    }
    ticketIds = await linkGithubPullRequest(repo, pull)
  }
  if (ticketIds.length === 0) return false

  await Promise.all(ticketIds.map((ticketId) => storePullComment(repo, ticketId, pullNumber, comment, kind)))
  return true
}

type TimelinePullSource = {
  event?: string
  source?: {
    issue?: { number: number; html_url?: string; pull_request?: unknown }
  }
}

function pullFromTimeline(event: TimelinePullSource, repo: GitHubRepo) {
  if (event.event !== 'cross-referenced') return null
  const source = event.source?.issue
  const prefix = `https://github.com/${repo.owner}/${repo.repo}/pull/`
  return source?.pull_request && source.html_url?.toLowerCase() === `${prefix}${source.number}`.toLowerCase()
    ? source.number
    : null
}

/** Import earlier PR activity on demand for a tracked issue. */
export async function syncGitHubIssuePullRequests(repo: GitHubRepo, issue: GithubReference, ticketId: number) {
  const client = await getInstallationOctokitById(repo.installation_id)
  const params = { owner: repo.owner, repo: repo.repo }
  const timeline = await client.paginate(client.rest.issues.listEventsForTimeline, {
    ...params, issue_number: issue.number, per_page: 100,
  })
  const linkedNumbers = new Set(
    timeline.flatMap((event) => {
      const number = pullFromTimeline(event as TimelinePullSource, repo)
      return number === null ? [] : [number]
    }),
  )
  const commentsToImport: { pullNumber: number; comment: GithubPullComment; kind: PullCommentKind }[] = []
  for (const pullNumber of linkedNumbers) {
    const { data: pull } = await client.rest.pulls.get({ ...params, pull_number: pullNumber })
    const relationship: PullRequestRelationship =
      referencedGithubIssues(pull.body ?? '', { ...params, number: pullNumber }).get(issue.number) ?? 'mentions'
    await saveGitHubTicketPullRequest({ ticketId, relationship, ...pullRecord(repo, pull) })
    const [comments, reviews] = await Promise.all([
      client.paginate(client.rest.issues.listComments, { ...params, issue_number: pullNumber, per_page: 100 }),
      client.paginate(client.rest.pulls.listReviewComments, { ...params, pull_number: pullNumber, per_page: 100 }),
    ])
    commentsToImport.push(...comments.map((comment) => ({ pullNumber, comment, kind: 'issuecomment' as const })))
    commentsToImport.push(...reviews.map((comment) => ({ pullNumber, comment, kind: 'discussion_r' as const })))
  }

  commentsToImport.sort((a, b) => (timestamp(a.comment.created_at) ?? '').localeCompare(timestamp(b.comment.created_at) ?? ''))
  let added = 0
  for (const { pullNumber, comment, kind } of commentsToImport) {
    if (await storePullComment(repo, ticketId, pullNumber, comment, kind)) added++
  }
  return { pullRequests: linkedNumbers.size, commentsAdded: added }
}
