import { describe, it, expect, vi, beforeEach } from 'vitest'

const h = vi.hoisted(() => ({
  reserve: vi.fn(),
  warn: vi.fn(),
}))

await import('@/lib/agent/core')

beforeEach(() => {
  vi.resetModules()
  vi.clearAllMocks()
  vi.doMock('@mastra/core/agent', () => ({ Agent: class { generate = vi.fn() } }))
  vi.doMock('@/lib/ai/models', () => ({
    chatModel: async () => ({}),
    DEFAULT_CHAT_MODEL: 'default',
    DEFAULT_FAST_MODEL: 'fast',
    NoAIProviderConfiguredError: class extends Error {},
  }))
  vi.doMock('@/lib/ai/embed', () => ({ embedText: async () => [0.1] }))
  vi.doMock('@/lib/db/queries/kb', () => ({ searchArticles: vi.fn(), getKBContext: async () => [] }))
  vi.doMock('@/lib/db/queries/faq', () => ({ getLatestFAQ: vi.fn() }))
  vi.doMock('@/lib/db/queries/tickets', () => ({ getTickets: vi.fn(), encodeTicketCursor: vi.fn(), decodeTicketCursor: vi.fn() }))
  vi.doMock('@/lib/ingest/pipeline', () => ({ processCommunityMessage: vi.fn() }))
  vi.doMock('@/lib/billing/usage', () => ({ reserveGeneration: h.reserve, commitDeflection: vi.fn() }))
  vi.doMock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: h.warn, error: vi.fn(), debug: vi.fn() } }))
})

async function generate() {
  const { generateAnswerCore } = await import('@/lib/agent/core')
  return generateAnswerCore(7, { question: 'How do I reset my password?' })
}

describe('generate_answer reply-limit refusals', () => {
  it('says the overage budget is reached when the budget stops replies', async () => {
    h.reserve.mockResolvedValue({ granted: false, reason: 'budget-limit', used: 4000, limit: 3000 })
    const res = await generate()
    expect(res.ok).toBe(false)
    if (res.ok) return
    expect(res.error.startsWith('Monthly overage budget reached')).toBe(true)
    expect(res.error).not.toContain('call limit')
    expect(h.warn).not.toHaveBeenCalled()
  })

  it('a paid plan call limit still shows the count', async () => {
    h.reserve.mockResolvedValue({ granted: false, reason: 'attempt-limit', used: 15000, limit: 15000 })
    const res = await generate()
    if (res.ok) throw new Error('expected a refusal')
    expect(res.error).toContain('(15000/15000)')
  })
})

