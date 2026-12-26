'use client'

import { useActionState } from 'react'
import { syncGitHubTicketActivityAction } from '@/lib/actions/github-ticket-activity'
import { githubPullUrl, type PullRequestRelationship } from '@/lib/github/pull-request-reference'

interface LinkedPullRequest {
  owner: string
  repo: string
  number: number
  title: string
  state: 'open' | 'closed' | 'merged'
  relationship: PullRequestRelationship
}

const STATE_LABEL = {
  open: 'Open',
  closed: 'Closed',
  merged: 'Merged',
}

export function GitHubPullRequestActivity({ ticketNumber, canSync, pullRequests }: {
  ticketNumber: number
  canSync: boolean
  pullRequests: LinkedPullRequest[]
}) {
  const [result, sync, pending] = useActionState(
    async () => syncGitHubTicketActivityAction(ticketNumber),
    null,
  )

  if (!canSync && pullRequests.length === 0) return null

  return (
    <section aria-label="Linked pull requests" className="min-w-0 space-y-3 rounded-lg border border-gray-200 bg-white p-4">
      <h2 className="text-xs font-semibold uppercase tracking-wide text-gray-600">Linked pull requests</h2>
      {pullRequests.length > 0 && (
        <ul className="space-y-3">
          {pullRequests.map((pull) => (
            <li key={githubPullUrl(pull)} className="min-w-0 space-y-0.5">
              <a
                href={githubPullUrl(pull)}
                target="_blank"
                rel="noreferrer"
                className="block break-words text-sm font-medium text-blue-700 hover:underline"
              >
                Pull request #{pull.number} · {pull.title}
              </a>
              <p className="text-xs text-gray-600">
                {STATE_LABEL[pull.state]} · {pull.relationship === 'fixes' ? 'Fixes this issue' : 'References this issue'}
              </p>
            </li>
          ))}
        </ul>
      )}
      {canSync && (
        <form action={sync} className="space-y-1">
          {pullRequests.length === 0 && (
            <p className="text-sm text-gray-600">Check GitHub for pull requests already linked to this issue.</p>
          )}
          <button
            type="submit"
            disabled={pending}
            className="min-h-11 rounded-md text-sm font-medium text-blue-700 hover:underline disabled:opacity-60"
          >
            {pending ? 'Syncing…' : 'Sync GitHub activity'}
          </button>
        </form>
      )}
      {result && (result.ok ? (
        <output className="block text-sm text-gray-700">
          {result.pullRequests === 0
            ? 'No linked pull requests found.'
            : result.commentsAdded === 0
              ? 'GitHub activity is up to date.'
              : `Added ${result.commentsAdded} ${result.commentsAdded === 1 ? 'comment' : 'comments'} from GitHub.`}
        </output>
      ) : <p role="alert" className="text-sm text-red-700">{result.error}</p>)}
    </section>
  )
}
