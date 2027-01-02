import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

// What staff see on a ticket the AI answered automatically: "Auto-answered" once
// the channel confirmed the answer, and a warning beside Approve when it did not.
// Both have auto_deflected = 1; the assessment's held_reason tells them apart, so
// the warning stays whatever happens to the draft.

const { none, ticketRow } = vi.hoisted(() => ({ none: () => null, ticketRow: { ai_draft_status: 'posted', held_reason: null as string | null } }))
vi.mock('@/auth', () => ({ auth: async () => ({ user: { id: '7', name: 'A' }, orgId: 3 }) }))
vi.mock('@/lib/db/queries/tickets', () => ({
  getTicketByOrgTicketNumber: async () => ({ id: 1, org_id: 3, org_ticket_number: 7, content: 'How do I reset?', source_platform: 'discord', source_channel_id: 'C1', source_thread_id: null, source_message_id: 'm', source_author_name: 'Bo', source_url: null, status: 'open', priority: 'P3', category: 'how_to', ai_summary: 'Reset password', ai_draft: 'THE ANSWER', ai_draft_status: ticketRow.ai_draft_status, ai_draft_skip_reason: null, severity_score: null, created_at: '2026-12-29T10:00:00Z', sla_response_deadline: null, sla_resolve_deadline: null, sla_response_met: null, sla_resolve_met: null, resolution_notes: null, discord_guild_id: null, discord_deleted_at: null, last_customer_reply_at: null }),
  getTicketReplies: async () => [], getTicketEvents: async () => [],
}))
vi.mock('@/lib/db/queries/assessments', () => ({ getAssessment: async () => ({ ticket_id: 1, confidence: 0.95, answered_fully: 1, auto_deflected: 1, reasoning: 'Matches the article.', held_reason: ticketRow.held_reason }) }))
vi.mock('@/lib/db/queries/github-ticket-pull-requests', () => ({ getGitHubTicketPullRequests: async () => [] }))
vi.mock('@/lib/db/queries/github', () => ({ getRepoByOwnerAndName: async () => null }))
vi.mock('@/lib/db/queries/members', () => ({ getOrgMembers: async () => [{ user_id: 7, role: 'member' }] }))
vi.mock('@/lib/db/queries/embeddings', () => ({ getRelatedTickets: async () => [] }))
vi.mock('@/lib/db/queries/feedback', () => ({ getFeedbackSummary: async () => ({ up: 0, down: 0 }) }))
vi.mock('@/lib/db/queries/kb', () => ({ getArticleBySourceTicket: async () => null }))
vi.mock('@/lib/db/queries/kb-answers', () => ({ getAnswerSourcesForTicket: async () => null }))
vi.mock('@/lib/db/queries/integrations', () => ({ getIntegration: async () => ({ auto_deflect_enabled: 1 }), parseGuildChannelMap: () => ({}) }))
vi.mock('@/lib/db/queries/email-messages', () => ({ getEmailMessagesForTicket: async () => [] }))
vi.mock('@/lib/actions/tickets', () => ({ updateAIDraftAction: none, postReplyAction: none, updateTicketStatusAction: none }))
vi.mock('@/components/tickets/reply-form', () => ({ ReplyForm: none }))
vi.mock('@/components/tickets/ticket-status-form', () => ({ TicketStatusForm: none }))
vi.mock('@/components/tickets/ticket-actions-menu', () => ({ TicketActionsMenu: none }))
vi.mock('@/components/tickets/feedback-buttons', () => ({ FeedbackButtons: none }))
vi.mock('@/components/tickets/promote-kb-button', () => ({ PromoteKBButton: none }))
vi.mock('@/components/tickets/github-pull-request-activity', () => ({ GitHubPullRequestActivity: none }))
vi.mock('@/components/notifications/mark-ticket-seen', () => ({ MarkTicketSeen: none }))
vi.mock('@/components/self-host-prompt/self-host-prompt', () => ({ SelfHostPrompt: none }))
import TicketDetailPage from '@/app/(dashboard)/tickets/[id]/page'

async function pageText(draftStatus: string, heldReason: string | null = null) {
  ticketRow.ai_draft_status = draftStatus
  ticketRow.held_reason = heldReason
  const html = renderToStaticMarkup(await TicketDetailPage({ params: Promise.resolve({ id: '7' }) }))
  return html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
}

describe('ticket page: an automatic answer', () => {
  beforeEach(() => vi.clearAllMocks())

  it('says auto-answered when it was posted', async () => {
    const text = await pageText('posted')
    expect(text).toContain('Auto-answered 95%')
    expect(text).not.toContain('may not have been posted')
  })

  it.each([
    ['is waiting for a person', 'needs_human'],
    ['was dismissed', 'overridden'],
    ['was approved', 'approved'],
    ['is still marked as posted', 'posted'],
  ])('asks for review and for a look at the conversation when it was not confirmed and the draft %s', async (_name, draftStatus) => {
    const text = await pageText(draftStatus, 'send_unconfirmed')
    expect(text).not.toMatch(/auto-answered/i)
    expect(text).toContain('Needs review 95%')
    expect(text).toContain('may not have been posted. Check the conversation before you send anything else')
  })

  it('asks for a look at the topic while a moderator decides', async () => {
    const text = await pageText('queued', 'send_queued')
    expect(text).toContain('Needs review 95%')
    expect(text).toContain('Check the topic to see whether it has been approved')
  })

  it('says the customer has no answer once the moderator rejected it', async () => {
    const text = await pageText('overridden', 'send_queued')
    expect(text).toContain('Needs review 95%')
    expect(text).toContain("the moderator rejected it, so the customer hasn&#x27;t seen it")
    expect(text).not.toContain('Check the topic')
  })
})
