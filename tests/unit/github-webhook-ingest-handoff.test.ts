// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { createHmac } from 'node:crypto'

// The GitHub webhook hands each ticket event to the ingest pipeline and leaves
// commenting on GitHub to other parts of the app. The pipeline here reports a
// new ticket whose draft is marked posted.

const SECRET = 'test-webhook-secret'
const ORG = 9

const h = vi.hoisted(() => ({
  processCommunityMessage: vi.fn(),
  recordThreadContextMessage: vi.fn(),
  getTicketByThreadId: vi.fn(),
  getInstallationOctokitById: vi.fn(),
  createComment: vi.fn(),
}))

vi.mock('@/lib/ingest/pipeline', () => ({
  processCommunityMessage: h.processCommunityMessage,
  recordThreadContextMessage: h.recordThreadContextMessage,
}))
vi.mock('@/lib/db/queries/tickets', () => ({ getTicketByThreadId: h.getTicketByThreadId }))
vi.mock('@/lib/db/queries/github', () => ({
  getRepoByOwnerAndName: vi.fn(async () => ({
    id: 1, org_id: 9, installation_id: 5, kb_enabled: 0, monitored_events: 'both',
  })),
}))
vi.mock('@/lib/db/queries/kb-sync-jobs', () => ({ enqueueKbSyncJob: vi.fn() }))
vi.mock('@/lib/github/kb-sync', () => ({ syncSingleDiscussionToKB: vi.fn() }))
vi.mock('@/lib/github/app', () => ({ getInstallationOctokitById: h.getInstallationOctokitById }))
vi.mock('@/lib/ingest/limits', async (orig) => ({
  ...(await orig<typeof import('@/lib/ingest/limits')>()),
  isIngestRateLimited: vi.fn(async () => false),
}))
vi.mock('@/lib/db/drizzle', () => ({
  getDb: () => ({
    select: () => ({ from: () => ({ where: () => ({ limit: async () => [{ aiDraft: 'draft', aiDraftStatus: 'posted', severityScore: 0.2 }] }) }) }),
  }),
}))

const repository = { name: 'r', owner: { login: 'o' } }
const user = { login: 'alice', id: 31, type: 'User' }

// Loaded while the file is collected so a slow cold load does not count
// against the first test's timeout.
const { POST } = await import('@/app/api/github/webhook/route')

function run(event: string, payload: object) {
  const body = JSON.stringify({ repository, installation: { id: 5 }, ...payload })
  const sig = 'sha256=' + createHmac('sha256', SECRET).update(body).digest('hex')
  return POST(new Request('http://localhost/api/github/webhook', {
    method: 'POST',
    headers: { 'x-github-event': event, 'x-hub-signature-256': sig, 'content-type': 'application/json' },
    body,
  }) as never)
}

beforeEach(() => {
  vi.clearAllMocks()
  process.env.GITHUB_WEBHOOK_SECRET = SECRET
  h.processCommunityMessage.mockResolvedValue({ ticket_id: 42 })
  h.getTicketByThreadId.mockResolvedValue(null)
  h.getInstallationOctokitById.mockResolvedValue({ rest: { issues: { createComment: h.createComment } } })
})

const issue = { number: 5, state: 'open', title: 'Broken thing', body: 'it does not work at all', user }
const discussion = { number: 12, title: 'How do I', body: 'set this up please', user }

const cases = [
  {
    name: 'an opened issue',
    event: 'issues',
    payload: { action: 'opened', issue },
    message: { messageId: 'github-issue-o-r-5', content: 'Broken thing\n\nit does not work at all' },
  },
  {
    name: 'a reopened issue',
    event: 'issues',
    payload: { action: 'reopened', issue },
    message: { messageId: 'github-issue-o-r-5', content: 'Broken thing\n\nit does not work at all' },
  },
  {
    name: 'an issue with no body',
    event: 'issues',
    payload: { action: 'opened', issue: { ...issue, body: null } },
    message: { messageId: 'github-issue-o-r-5', content: 'Broken thing' },
  },
  {
    name: 'an issue comment',
    event: 'issue_comment',
    payload: { action: 'created', issue, comment: { id: 77, body: 'I see the same thing here', user } },
    message: {
      messageId: 'github-issue-comment-o-r-77',
      threadId: 'github-issue-o-r-5',
      content: 'I see the same thing here',
    },
  },
  {
    name: 'a new discussion',
    event: 'discussion',
    payload: { action: 'created', discussion },
    message: { messageId: 'github-discussion-o-r-12', content: 'How do I\n\nset this up please' },
  },
  {
    name: 'a discussion comment',
    event: 'discussion_comment',
    payload: { action: 'created', discussion, comment: { id: 90, body: 'a reply inside the discussion', user } },
    message: {
      messageId: 'github-discussion-comment-o-r-90',
      threadId: 'github-discussion-o-r-12',
      content: 'a reply inside the discussion',
    },
  },
]

describe('GitHub webhook hands ticket events to the ingest pipeline', () => {
  it.each(cases)('passes $name to the pipeline and posts no comment', async ({ event, payload, message }) => {
    const res = await run(event, payload)

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true })
    expect(h.processCommunityMessage).toHaveBeenCalledTimes(1)
    expect(h.processCommunityMessage).toHaveBeenCalledWith(
      { ...message, authorId: '31', authorName: 'alice', channelId: 'o/r', platform: 'github' },
      ORG,
    )
    expect(h.getInstallationOctokitById).not.toHaveBeenCalled()
    expect(h.createComment).not.toHaveBeenCalled()
  })

  it.each(cases)('acknowledges $name when the pipeline fails', async ({ event, payload }) => {
    h.processCommunityMessage.mockRejectedValue(new Error('pipeline unavailable'))

    const res = await run(event, payload)

    expect(res.status).toBe(200)
    expect(h.processCommunityMessage).toHaveBeenCalledTimes(1)
    expect(h.getInstallationOctokitById).not.toHaveBeenCalled()
  })
})
