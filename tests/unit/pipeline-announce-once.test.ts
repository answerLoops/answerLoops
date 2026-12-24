import { describe, it, expect, vi, beforeEach } from 'vitest'

// The stuck-ticket sweep retries a failed draft by running the ticket's whole
// background job again. That job also announces the ticket (dashboard
// notification, push, SLA breach check), so every retry
// used to announce it again. The announcement now happens only for the run
// that claims it, and the draft is still retried. A job that fails outright
// records the failure so the retries stay bounded.

const m = vi.hoisted(() => ({
  claimNewTicketAnnouncement: vi.fn(async (_id: number) => true),
  runAIAgent: vi.fn(async (..._args: unknown[]) => undefined),
  createNotification: vi.fn(async (..._args: unknown[]) => undefined),
  sendPushToAll: vi.fn(async (..._args: unknown[]) => undefined),
  sendSystemEmail: vi.fn(async (..._args: unknown[]) => true),
  checkSlaBreaches: vi.fn(async (_orgId: number) => []),
  recordAIDraftFailure: vi.fn(async (_p: unknown) => undefined),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

vi.mock('next/server', () => ({ after: (fn: () => unknown) => fn() }))
vi.mock('@/lib/ai/triage', () => ({
  triageMessage: vi.fn(async () => ({ category: 'how_to', severity_score: 0.4, summary: 'Password reset', suggested_priority: 'medium' })),
}))
vi.mock('@/lib/ai/models', () => ({ NoAIProviderConfiguredError: class extends Error {} }))
vi.mock('@/lib/db/queries/tickets', () => ({
  claimNewTicketAnnouncement: m.claimNewTicketAnnouncement,
  createTicket: vi.fn(),
  getTicketBySourceMessageId: vi.fn(),
  getTicketByThreadId: vi.fn(),
  recordCustomerReply: vi.fn(),
  recordThreadContext: vi.fn(),
  updateTicketTriage: vi.fn(async () => undefined),
}))
vi.mock('@/lib/db/queries/notifications', () => ({ createNotification: m.createNotification }))
vi.mock('@/lib/sla/engine', () => ({
  calculateDeadlines: vi.fn(async () => ({ sla_response_deadline: null, sla_resolve_deadline: null })),
  checkSlaBreaches: m.checkSlaBreaches,
}))
vi.mock('@/lib/push/notify', () => ({ sendPushToAll: m.sendPushToAll }))
vi.mock('@/lib/tickets/notify-activity', () => ({ notifyTicketActivity: vi.fn() }))
// Per-ticket emails are gone: new tickets and missed targets are counted in
// the daily email instead. Any team email would go through this sender.
vi.mock('@/lib/email/system', () => ({ sendSystemEmail: m.sendSystemEmail, systemEmailConfigured: () => true }))
vi.mock('@/lib/ai/agent', () => ({ runAIAgent: m.runAIAgent }))
vi.mock('@/lib/ai/draft-failure', () => ({ recordAIDraftFailure: m.recordAIDraftFailure }))
vi.mock('@/lib/channels/post-reply', () => ({ sendKeepAlive: vi.fn() }))
vi.mock('@/lib/ai/embed', () => ({ embedTextWithModel: vi.fn(async () => ({ embedding: [0.1, 0.2], model: 'm' })) }))
vi.mock('@/lib/ai/related', () => ({ findRelated: vi.fn(() => []), isDuplicate: vi.fn(() => false) }))
vi.mock('@/lib/db/queries/embeddings', () => ({
  saveEmbedding: vi.fn(),
  getCandidateVectors: vi.fn(async () => []),
  replaceLinks: vi.fn(),
  getPriorAnswers: vi.fn(async () => []),
}))
vi.mock('@/lib/db/queries/kb', () => ({ getKBContext: vi.fn(async () => []) }))
vi.mock('@/lib/logger', () => ({ logger: m.logger }))
vi.mock('@/lib/retry', () => ({ withRetry: (fn: () => unknown) => fn() }))

import { runBackgroundEnrichment } from '@/lib/ingest/pipeline'
import type { Ticket } from '@/types'

const ticket = {
  id: 7,
  content: 'How do I reset my password?',
  org_ticket_number: 3,
  source_author_name: 'member',
  source_platform: 'discord',
  source_channel_id: 'C1',
  source_thread_id: null,
  source_message_id: 'M1',
  category: 'general_question',
  ai_summary: 'How do I reset my password?',
  priority: 'medium',
  severity_score: 0.3,
} as unknown as Ticket

const newQuestionNotifications = () => m.createNotification.mock.calls.filter((c) => c[0] === 'new_question')

beforeEach(() => {
  vi.clearAllMocks()
  m.claimNewTicketAnnouncement.mockResolvedValue(true)
})

describe('runBackgroundEnrichment announces a ticket once', () => {
  it('announces on the run that claims the announcement, with the real triage', async () => {
    await runBackgroundEnrichment(ticket, 1)

    expect(m.claimNewTicketAnnouncement).toHaveBeenCalledWith(7)
    expect(newQuestionNotifications()).toHaveLength(1)
    expect(newQuestionNotifications()[0][1]).toContain('Password reset')
    expect(m.sendPushToAll).toHaveBeenCalledTimes(1)
    expect(m.checkSlaBreaches).toHaveBeenCalledTimes(1)
    expect(m.sendSystemEmail).not.toHaveBeenCalled()
    expect(m.runAIAgent).toHaveBeenCalledTimes(1)
  })

  it('a retry of an already-announced ticket redrafts without notifying or pushing again', async () => {
    m.claimNewTicketAnnouncement.mockResolvedValue(false)
    await runBackgroundEnrichment(ticket, 1)

    expect(newQuestionNotifications()).toHaveLength(0)
    expect(m.sendPushToAll).not.toHaveBeenCalled()
    expect(m.checkSlaBreaches).not.toHaveBeenCalled()
    // The draft itself is still retried.
    expect(m.runAIAgent).toHaveBeenCalledTimes(1)
  })

  it('notifies the bell and push for a new critical ticket, and sends no email', async () => {
    const triage = await import('@/lib/ai/triage')
    vi.mocked(triage.triageMessage).mockResolvedValueOnce({
      category: 'bug_report',
      severity_score: 0.95,
      summary: 'Checkout is down',
      suggested_priority: 'critical',
    } as never)
    m.checkSlaBreaches.mockResolvedValueOnce([{ id: 9, org_ticket_number: 4 }] as never)
    await runBackgroundEnrichment(ticket, 1)

    expect(newQuestionNotifications()).toHaveLength(1)
    expect(newQuestionNotifications()[0][1]).toContain('Checkout is down')
    expect(m.sendPushToAll).toHaveBeenCalledTimes(1)
    expect(m.checkSlaBreaches).toHaveBeenCalledWith(1)
    expect(m.sendSystemEmail).not.toHaveBeenCalled()
  })

  it('records the failure when the job fails outside the agent, so retries stay bounded', async () => {
    const err = Object.assign(new Error('bad request'), { statusCode: 400 })
    m.runAIAgent.mockRejectedValueOnce(err)
    await runBackgroundEnrichment(ticket, 1)

    expect(m.recordAIDraftFailure).toHaveBeenCalledWith({ ticketId: 7, orgId: 1, orgTicketNumber: 3, error: err })
  })

  it('records nothing when the job succeeds', async () => {
    await runBackgroundEnrichment(ticket, 1)
    expect(m.recordAIDraftFailure).not.toHaveBeenCalled()
  })
})
