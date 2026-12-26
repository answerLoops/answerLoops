// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHmac } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { githubReference } from '@/lib/github/reference'
import type { GitHubRepo } from '@/types'

const MIGRATION = '0123_github_ticket_pull_requests'

describe('linked GitHub pull requests migration', () => {
  const migration = readFileSync(join(process.cwd(), 'drizzle', `${MIGRATION}.sql`), 'utf8')
    .replace(/"/g, '')

  it('stores one link per ticket, connected repository, and pull request', () => {
    expect(migration).toMatch(/CREATE TABLE IF NOT EXISTS\s+github_ticket_pull_requests\s*\(/i)
    expect(migration).toMatch(/CREATE INDEX IF NOT EXISTS\s+idx_github_ticket_pull_requests_repo_pull\s+ON github_ticket_pull_requests\s*\(github_repo_id, pull_number\)/i)
    expect(migration).toMatch(/PRIMARY KEY\s*\(\s*ticket_id\s*,\s*github_repo_id\s*,\s*pull_number\s*\)/i)
  })

  it('removes links when either the ticket or the connected repository is deleted', () => {
    expect(migration).toMatch(/ticket_id\s+\w+\s+NOT NULL\s+REFERENCES\s+tickets\s*\(\s*id\s*\)\s+ON DELETE CASCADE/i)
    expect(migration).toMatch(/github_repo_id\s+\w+\s+NOT NULL\s+REFERENCES\s+github_repos\s*\(\s*id\s*\)\s+ON DELETE CASCADE/i)
  })

  it('has its own migration number immediately after the reply index', () => {
    const files = readdirSync(join(process.cwd(), 'drizzle')).filter((file) => file.endsWith('.sql')).sort()
    expect(files.filter((file) => file.startsWith('0123_'))).toEqual([`${MIGRATION}.sql`])
    expect(files[files.indexOf(`${MIGRATION}.sql`) - 1]).toBe('0122_latest_customer_reply_index.sql')
  })
})

const linkedActivity = vi.hoisted(() => ({
  linkGithubPullRequest: vi.fn(),
  handleGithubPullComment: vi.fn(),
}))
const db = vi.hoisted(() => ({
  findGitHubPullRequestTickets: vi.fn(),
  saveGitHubTicketPullRequest: vi.fn(),
  getTicketByThreadId: vi.fn(),
  recordCustomerReply: vi.fn(),
  recordThreadContext: vi.fn(),
}))
const installationClient = vi.hoisted(() => vi.fn())
const repo: GitHubRepo = {
  id: 4,
  org_id: 7,
  installation_id: 716,
  owner: 'answerLoops',
  repo: 'answerLoops',
  is_private: 0,
  kb_enabled: 0,
  monitored_events: 'both',
  kb_last_synced: null,
  kb_synced_commit: null,
  kb_chunk_count: 0,
  kb_paths: null,
  kb_sync_result: null,
  kb_sync_interval_days: null,
  auto_deflect_enabled: 0,
  added_at: '2026-12-23T12:00:00Z',
}

vi.mock('@/lib/github/pull-request-activity', () => linkedActivity)
vi.mock('@/lib/db/queries/github', () => ({ getRepoByOwnerAndName: async () => repo }))
vi.mock('@/lib/db/queries/tickets', () => ({
  getTicketByThreadId: db.getTicketByThreadId,
  recordCustomerReply: db.recordCustomerReply,
  recordThreadContext: db.recordThreadContext,
}))
vi.mock('@/lib/db/queries/github-ticket-pull-requests', () => ({
  findGitHubPullRequestTickets: db.findGitHubPullRequestTickets,
  saveGitHubTicketPullRequest: db.saveGitHubTicketPullRequest,
}))
vi.mock('@/lib/db/queries/kb-sync-jobs', () => ({ enqueueKbSyncJob: vi.fn() }))
vi.mock('@/lib/github/kb-sync', () => ({ syncSingleDiscussionToKB: vi.fn() }))
vi.mock('@/lib/github/app', () => ({ getInstallationOctokitById: installationClient }))
vi.mock('@/lib/ingest/pipeline', () => ({
  processCommunityMessage: vi.fn(),
  recordThreadContextMessage: vi.fn(),
}))
vi.mock('@/lib/ingest/limits', () => ({
  isIngestRateLimited: vi.fn(async () => false),
  WEBHOOK_MAX_BODY_BYTES: 100_000,
}))

const pull = {
  number: 944,
  title: 'fix: replace deflection wording with replies in dashboard and docs',
  body: 'Fixes #716',
  state: 'open',
  merged: false,
  updated_at: '2026-12-26T13:00:00Z',
}
const comment = {
  id: 8100385204,
  body: 'Any time @NathanTarbert ! Thank you for guiding me through all of this',
  html_url: 'https://github.com/answerLoops/answerLoops/pull/944#issuecomment-8100385204',
  author_association: 'CONTRIBUTOR',
  created_at: '2026-12-26T13:00:00Z',
  user: { id: 944, login: 'aminamos', type: 'User' },
}
const secret = '<test-github-webhook-secret>'

async function post(event: string, payload: object) {
  const body = JSON.stringify({
    repository: { name: repo.repo, owner: { login: repo.owner } },
    installation: { id: repo.installation_id },
    ...payload,
  })
  const sig = createHmac('sha256', secret).update(body).digest('hex')
  const { POST } = await import('@/app/api/github/webhook/route')
  return POST(new Request('http://localhost/api/github/webhook', {
    method: 'POST',
    headers: { 'x-github-event': event, 'x-hub-signature-256': `sha256=${sig}`, 'content-type': 'application/json' },
    body,
  }) as never)
}

describe('signed GitHub events for linked pull requests', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv('GITHUB_WEBHOOK_SECRET', secret)
    linkedActivity.handleGithubPullComment.mockResolvedValue(true)
  })

  afterEach(() => vi.unstubAllEnvs())

  it('passes a PR opened event to the workspace repository’s linkage service', async () => {
    const response = await post('pull_request', { action: 'opened', number: pull.number, pull_request: pull })

    expect(response.status).toBe(200)
    expect(linkedActivity.linkGithubPullRequest).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ id: repo.id, org_id: repo.org_id }),
      expect.objectContaining(pull),
    )
    expect(linkedActivity.handleGithubPullComment).not.toHaveBeenCalled()
  })

  it('passes PR close state to the linkage service without treating it as a reply', async () => {
    const merged = { ...pull, state: 'closed', merged: true }
    const response = await post('pull_request', { action: 'closed', number: pull.number, pull_request: merged })

    expect(response.status).toBe(200)
    expect(linkedActivity.linkGithubPullRequest).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ id: repo.id, org_id: repo.org_id }),
      expect.objectContaining(merged),
    )
    expect(linkedActivity.handleGithubPullComment).not.toHaveBeenCalled()
  })

  it('routes a top-level PR comment as a PR reply rather than ordinary issue ingest', async () => {
    const response = await post('issue_comment', {
      action: 'created',
      issue: { ...pull, pull_request: { html_url: 'https://github.com/answerLoops/answerLoops/pull/944' } },
      comment,
    })

    expect(response.status).toBe(200)
    expect(linkedActivity.handleGithubPullComment).toHaveBeenCalledOnce()
    const [configuredRepo, pullNumber, forwardedComment, kind] = linkedActivity.handleGithubPullComment.mock.calls[0]
    expect(configuredRepo).toMatchObject({ id: repo.id, org_id: repo.org_id })
    expect(pullNumber).toBe(pull.number)
    expect(forwardedComment).toMatchObject(comment)
    expect(kind).toBe('issuecomment')
    expect((await import('@/lib/ingest/pipeline')).processCommunityMessage).not.toHaveBeenCalled()
  })

  it('routes inline review comments to the same pull request', async () => {
    const reviewComment = {
      ...comment,
      id: 8100385212,
      html_url: 'https://github.com/answerLoops/answerLoops/pull/944#discussion_r8100385212',
      path: 'content/docs/product/dashboard.mdx',
    }
    const response = await post('pull_request_review_comment', {
      action: 'created',
      pull_request: pull,
      comment: reviewComment,
    })

    expect(response.status).toBe(200)
    expect(linkedActivity.handleGithubPullComment).toHaveBeenCalledOnce()
    const [configuredRepo, pullNumber, forwardedComment, kind] = linkedActivity.handleGithubPullComment.mock.calls[0]
    expect(configuredRepo).toMatchObject({ id: repo.id, org_id: repo.org_id })
    expect(pullNumber).toBe(pull.number)
    expect(forwardedComment).toMatchObject(reviewComment)
    expect(kind).toBe('discussion_r')
  })

  it('ignores a PR delivery belonging to a different installation', async () => {
    const response = await post('pull_request', {
      action: 'opened',
      pull_request: pull,
      installation: { id: repo.installation_id + 1 },
    })

    expect(response.status).toBe(200)
    expect(linkedActivity.linkGithubPullRequest).not.toHaveBeenCalled()
  })
})

const realActivity = await vi.importActual<typeof import('@/lib/github/pull-request-activity')>('@/lib/github/pull-request-activity')

describe('linked pull request reply capture', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    db.findGitHubPullRequestTickets.mockResolvedValue([])
    db.getTicketByThreadId.mockResolvedValue(null)
    db.recordCustomerReply.mockResolvedValue(true)
    db.recordThreadContext.mockResolvedValue(true)
  })

  it('links the tracked issue, records the closing relationship, and saves Amin’s reply to that ticket', async () => {
    db.getTicketByThreadId.mockResolvedValue({ id: 31 })
    const getPull = vi.fn().mockResolvedValue({ data: pull })
    installationClient.mockResolvedValue({ rest: { pulls: { get: getPull } } })

    await expect(realActivity.handleGithubPullComment(repo, 944, comment, 'issuecomment')).resolves.toBe(true)

    expect(getPull).toHaveBeenCalledExactlyOnceWith({ owner: repo.owner, repo: repo.repo, pull_number: 944 })
    expect(db.getTicketByThreadId).toHaveBeenCalledExactlyOnceWith('github-issue-answerLoops-answerLoops-716', repo.org_id, 'github')
    expect(db.saveGitHubTicketPullRequest).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      ticketId: 31, githubRepoId: repo.id, pullNumber: 944, state: 'open', relationship: 'fixes',
    }))
    expect(db.recordCustomerReply).toHaveBeenCalledExactlyOnceWith(31, comment.body, {
      authorName: 'aminamos',
      messageId: 'github-pr-comment:answerLoops/answerLoops#944:issuecomment:8100385204',
      occurredAt: '2026-12-26T13:00:00.000Z',
    })
    expect(db.recordThreadContext).not.toHaveBeenCalled()
  })

  it('keeps maintainers’ comments in the ticket without adding a new reply', async () => {
    db.findGitHubPullRequestTickets.mockResolvedValue([{ ticketId: 31, relationship: 'fixes' }])
    const maintainer = { ...comment, author_association: 'MEMBER' }

    await expect(realActivity.handleGithubPullComment(repo, 944, maintainer, 'discussion_r')).resolves.toBe(true)

    expect(db.recordThreadContext).toHaveBeenCalledExactlyOnceWith(31, maintainer.body, expect.objectContaining({
      messageId: 'github-pr-comment:answerLoops/answerLoops#944:discussion_r:8100385204',
    }))
    expect(db.recordCustomerReply).not.toHaveBeenCalled()
    expect(installationClient).not.toHaveBeenCalled()
  })

  it('imports earlier PR replies from the tracked issue timeline by their original timestamps', async () => {
    const timeline = vi.fn()
    const issueComments = vi.fn()
    const reviewComments = vi.fn()
    const getPull = vi.fn().mockResolvedValue({ data: pull })
    const earlier = { ...comment, id: 8100385100, created_at: '2026-12-24T13:00:00Z' }
    const paginate = vi.fn(async (operation) => {
      if (operation === timeline) {
        return [
          { event: 'cross-referenced', source: { issue: {
            number: 944,
            html_url: 'https://github.com/answerLoops/answerLoops/pull/944',
            pull_request: {},
          } } },
          { event: 'cross-referenced', source: { issue: {
            number: 945,
            html_url: 'https://github.com/another-org/another-repo/pull/945',
            pull_request: {},
          } } },
        ]
      }
      if (operation === issueComments) return [comment]
      if (operation === reviewComments) return [earlier]
      throw new Error('Unknown timeline or comment operation')
    })
    installationClient.mockResolvedValue({
      paginate,
      rest: {
        issues: { listEventsForTimeline: timeline, listComments: issueComments },
        pulls: { get: getPull, listReviewComments: reviewComments },
      },
    })
    const issue = githubReference({
      source_message_id: 'github-issue-answerLoops-answerLoops-716',
      source_channel_id: 'answerLoops/answerLoops',
    })!

    await expect(realActivity.syncGitHubIssuePullRequests(repo, issue, 31)).resolves.toEqual({
      pullRequests: 1, commentsAdded: 2,
    })

    expect(paginate).toHaveBeenCalledWith(timeline, expect.objectContaining({ issue_number: 716 }))
    expect(getPull).toHaveBeenCalledExactlyOnceWith({ owner: repo.owner, repo: repo.repo, pull_number: 944 })
    expect(db.recordCustomerReply).toHaveBeenNthCalledWith(1, 31, earlier.body, expect.objectContaining({
      messageId: 'github-pr-comment:answerLoops/answerLoops#944:discussion_r:8100385100',
      occurredAt: '2026-12-24T13:00:00.000Z',
    }))
    expect(db.recordCustomerReply).toHaveBeenNthCalledWith(2, 31, comment.body, expect.objectContaining({
      messageId: 'github-pr-comment:answerLoops/answerLoops#944:issuecomment:8100385204',
      occurredAt: '2026-12-26T13:00:00.000Z',
    }))
  })

  it('leaves an untracked pull request comment out of the ticket queue', async () => {
    await expect(realActivity.handleGithubPullComment(repo, 944, comment, 'issuecomment', pull)).resolves.toBe(false)

    expect(db.getTicketByThreadId).toHaveBeenCalledExactlyOnceWith('github-issue-answerLoops-answerLoops-716', repo.org_id, 'github')
    expect(db.saveGitHubTicketPullRequest).not.toHaveBeenCalled()
    expect(db.recordCustomerReply).not.toHaveBeenCalled()
    expect(db.recordThreadContext).not.toHaveBeenCalled()
  })
})
