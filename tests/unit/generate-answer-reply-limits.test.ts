import { describe, it, expect, vi, beforeEach } from 'vitest'

/**
 * generate_answer refusals for the overage budget and the trial's reply
 * allowance. Each needs its own message: neither is a call-count limit, so
 * neither should tell the caller about calls or log the attempt-limit warning,
 * and the trial message never states the allowance.
 */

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

  it('says the trial reply limit is reached without stating it', async () => {
    h.reserve.mockResolvedValue({ granted: false, reason: 'trial-limit', used: 4321, limit: 4321 })
    const res = await generate()
    expect(res.ok).toBe(false)
    if (res.ok) return
    expect(res.error.startsWith('Trial reply limit reached')).toBe(true)
    expect(res.error).not.toMatch(/\d/)
    expect(h.warn).not.toHaveBeenCalled()
  })

  it('the trial call limit says so without numbers, and logs them for staff', async () => {
    h.reserve.mockResolvedValue({ granted: false, reason: 'attempt-limit', used: 200, limit: 200, trial: true })
    const res = await generate()
    expect(res.ok).toBe(false)
    if (res.ok) return
    expect(res.error.startsWith('Monthly generate_answer call limit reached')).toBe(true)
    expect(res.error).not.toMatch(/\d/)
    expect(h.warn).toHaveBeenCalledWith('generate_answer attempt limit reached', expect.objectContaining({ used: 200, limit: 200 }))
  })

  it('a paid plan call limit still shows the count', async () => {
    h.reserve.mockResolvedValue({ granted: false, reason: 'attempt-limit', used: 15000, limit: 15000, trial: false })
    const res = await generate()
    if (res.ok) throw new Error('expected a refusal')
    expect(res.error).toContain('(15000/15000)')
  })
})

