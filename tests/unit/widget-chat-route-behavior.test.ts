import { describe, it, expect, vi, beforeEach } from 'vitest'
import { widgetChatRequest, drain, userMsg, assistantMsg } from './support/widget-chat-envelope'

/**
 * Behavioural coverage for the reworked widget chat route: retrieval started
 * after the quota grant and overlapped with model resolution, the paired
 * per-token rate-limit counters, the display-only genui tools grounded in the
 * same context block as the instructions, and the single timing log line.
 * Complements widget-chat-quota-and-validation.test.ts (validation / quota /
 * release basics), which this file deliberately does not repeat.
 */

const VALID_TOKEN = 'b'.repeat(48)

const h = vi.hoisted(() => ({
  reserveGeneration: vi.fn(),
  releaseGeneration: vi.fn(async () => {}),
  commitDeflection: vi.fn(async () => {}),
  rateLimitShared: vi.fn(),
  getOrgByWidgetToken: vi.fn(),
  orgHasFeature: vi.fn(),
  chatModel: vi.fn(),
  embedText: vi.fn(),
  getWidgetKBContext: vi.fn(),
  loggerInfo: vi.fn(),
  agentConfigs: [] as Record<string, any>[],
  streamCalls: [] as { query: string }[],
  streamChunks: [] as unknown[],
  findSourceLinks: vi.fn(),
  // Queries the fake model searches the knowledge base with mid-turn, in order.
  searches: [] as string[],
}))

class FakeNoProviderError extends Error {}

vi.mock('@/lib/billing/usage', () => ({
  reserveGeneration: h.reserveGeneration,
  releaseGeneration: h.releaseGeneration,
  commitDeflection: h.commitDeflection,
}))
vi.mock('@/lib/ratelimit', () => ({ rateLimitShared: h.rateLimitShared }))
vi.mock('@/lib/db/queries/widgets', () => ({ getOrgByWidgetToken: h.getOrgByWidgetToken }))
vi.mock('@/lib/billing/entitlements-server', () => ({ orgHasFeature: h.orgHasFeature }))
vi.mock('@/lib/ai/models', () => ({
  chatModel: h.chatModel,
  DEFAULT_FAST_MODEL: 'fake-model',
  NoAIProviderConfiguredError: FakeNoProviderError,
}))
vi.mock('@/lib/http/origin-guard', () => ({ verifyOriginProxy: () => null }))
vi.mock('@/lib/widget/render-token', () => ({ verifyRenderToken: () => true }))
vi.mock('@/lib/http/client-ip', () => ({ clientIp: () => '203.0.113.9' }))
vi.mock('@/lib/ai/embed', () => ({
  embedTextWithModel: async (text: string, orgId?: number) => ({ embedding: await h.embedText(text, orgId), model: 'test-embed-model' }),
}))
vi.mock('@/lib/ai/embedding-pin', () => ({ getPinnedModel: async () => 'test-embed-model' }))
vi.mock('@/lib/db/queries/kb', () => ({ getWidgetKBContext: h.getWidgetKBContext }))
// Only the database lookup is replaced; the stream step that adds the links is the real one.
vi.mock('@/lib/widget/source-links', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/widget/source-links')>()),
  findSourceLinks: h.findSourceLinks,
}))
vi.mock('@/lib/ai/memory', () => ({ getWidgetChatMemory: () => ({}) }))
vi.mock('@/lib/logger', () => ({
  logger: { info: h.loggerInfo, warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))
vi.mock('@mastra/core/agent', () => ({
  Agent: class {
    config: Record<string, any>
    constructor(config: Record<string, any>) {
      this.config = config
      h.agentConfigs.push(config)
    }
    async stream(query: string, options?: { onFinish?: () => void | Promise<void> }) {
      h.streamCalls.push({ query })
      for (const q of h.searches) await this.config.tools.search_knowledge_base.execute({ query: q }, {})
      await options?.onFinish?.()
      const chunks = h.streamChunks
      return {
        fullStream: new ReadableStream({
          start(c) {
            for (const ch of chunks) c.enqueue(ch)
            c.close()
          },
        }),
      }
    }
  },
}))

async function callRoute(query = 'how do I reset my password?') {
  const { POST } = await import('@/app/api/widget/chat/route')
  return POST(widgetChatRequest({ widgetToken: VALID_TOKEN, visitorId: 'v1', messages: [userMsg(query)] }))
}

const textDelta = (text: string) => ({ type: 'text-delta', payload: { id: 't1', text }, runId: 'r', from: 'AGENT' })

// Load these once while the file is collected. Cold-loading them can take
// several seconds on a busy machine, and inside the first test that load
// counts against the test's 5s timeout. Later imports in this file reuse the
// packages loaded here.
await import('@/app/api/widget/chat/route')
await import('@/lib/widget/embed-cache')

beforeEach(async () => {
  vi.clearAllMocks()
  h.agentConfigs.length = 0
  h.streamCalls.length = 0
  h.streamChunks = []
  h.searches = []
  const { clearEmbedQueryCache } = await import('@/lib/widget/embed-cache')
  clearEmbedQueryCache()
  h.rateLimitShared.mockResolvedValue({ ok: true })
  h.getOrgByWidgetToken.mockResolvedValue({ id: 77, name: 'Acme', widget_token: VALID_TOKEN })
  // Follow-up suggestions are a Pro feature: off unless a test turns the plan on.
  h.orgHasFeature.mockResolvedValue(false)
  h.reserveGeneration.mockResolvedValue({ granted: true, generationId: 9 })
  h.chatModel.mockResolvedValue({ id: 'fake-model' })
  h.embedText.mockResolvedValue([0.1, 0.2])
  h.getWidgetKBContext.mockResolvedValue({ articles: [], matched: false })
  h.findSourceLinks.mockResolvedValue([])
})

describe('widget chat route: retrieval only starts after the quota grant', () => {
  it('a 402 refusal never embeds, searches the KB, or resolves a model', async () => {
    h.reserveGeneration.mockResolvedValueOnce({ granted: false, reason: 'deflection-limit', used: 5, limit: 5 })
    const res = await callRoute('refused question')
    expect(res.status).toBe(402)
    expect(h.embedText).not.toHaveBeenCalled()
    expect(h.getWidgetKBContext).not.toHaveBeenCalled()
    expect(h.chatModel).not.toHaveBeenCalled()
    expect(h.agentConfigs).toHaveLength(0)
  })

  it('a granted request embeds with the org id and searches that org KB', async () => {
    const res = await callRoute('granted question')
    expect(res.status).toBe(200)
    await drain(res)
    expect(h.embedText).toHaveBeenCalledWith('granted question', 77)
    expect(h.getWidgetKBContext).toHaveBeenCalledWith([0.1, 0.2], 5, 77)
  })
})

describe('widget chat route: short follow-ups search with the previous question', () => {
  async function callWith(messages: unknown[]) {
    const { POST } = await import('@/app/api/widget/chat/route')
    return POST(widgetChatRequest({ widgetToken: VALID_TOKEN, visitorId: 'v1', messages }))
  }

  it('searches "and for teams?" together with the question before it', async () => {
    const res = await callWith([userMsg('What does it cost?'), assistantMsg('The Pro plan is $149 a month.'), userMsg('and for teams?')])
    await drain(res)
    expect(h.embedText).toHaveBeenCalledWith('What does it cost?\nand for teams?', 77)
    // The assistant still answers the visitor's actual message.
    expect(h.streamCalls[0].query).toBe('and for teams?')
  })

  it('searches a message that stands alone on its own', async () => {
    const res = await callWith([userMsg('What does it cost?'), assistantMsg('…'), userMsg('How do I connect my Discord server?')])
    await drain(res)
    expect(h.embedText).toHaveBeenCalledWith('How do I connect my Discord server?', 77)
  })
})

describe('widget chat route: a missing AI provider releases the slot and builds no agent', () => {
  it('returns 503, releases the generation id, and never constructs the Agent', async () => {
    h.chatModel.mockRejectedValueOnce(new FakeNoProviderError('none'))
    const res = await callRoute('no provider question')
    expect(res.status).toBe(503)
    expect(h.releaseGeneration).toHaveBeenCalledTimes(1)
    expect(h.releaseGeneration).toHaveBeenCalledWith(9)
    expect(h.agentConfigs).toHaveLength(0)
    expect(h.streamCalls).toHaveLength(0)
    expect(h.commitDeflection).not.toHaveBeenCalled()
  })
})

describe('widget chat route: retrieval failure is non-fatal', () => {
  it('still streams an answer without KB context when the embedding step throws', async () => {
    // Down for every lookup, including the contact-details lookup a
    // knowledge-base-only widget also makes (lib/widget/contact-context.ts).
    h.embedText.mockRejectedValue(new Error('embedding provider down'))
    const res = await callRoute('embedding failure question')
    expect(res.status).toBe(200)
    await drain(res)
    expect(h.streamCalls).toHaveLength(1)
    expect(h.agentConfigs[0].instructions).not.toContain('Knowledge base context')
    expect(h.getWidgetKBContext).not.toHaveBeenCalled()
    expect(h.releaseGeneration).not.toHaveBeenCalled()
    expect(h.commitDeflection).toHaveBeenCalledWith(77, 9)
  })

  it('still streams when the KB search throws', async () => {
    h.getWidgetKBContext.mockRejectedValueOnce(new Error('db down'))
    const res = await callRoute('kb failure question')
    expect(res.status).toBe(200)
    await drain(res)
    expect(h.streamCalls).toHaveLength(1)
    expect(h.agentConfigs[0].instructions).not.toContain('Knowledge base context')
  })
})

describe('widget chat route: genui tools are grounded in the same context block as the instructions', () => {
  const KB = [
    {
      summary: 'Billing help',
      answer: 'See https://docs.acme.test/billing for details or email help@acme.test or call +1 (555) 010-2030.',
    },
  ]

  it('registers exactly the twelve display-only tools and the knowledge-base search', async () => {
    const res = await callRoute('tools question')
    await drain(res)
    expect(Object.keys(h.agentConfigs[0].tools).sort()).toEqual(
      ['search_knowledge_base', 'show_callout', 'show_checklist', 'show_choices', 'show_code_snippet', 'show_comparison', 'show_contact_options', 'show_diagram', 'show_key_facts', 'show_link_card', 'show_steps', 'show_table', 'show_timeline'].sort()
    )
  })

  describe('follow-up suggestions', () => {
    const TWELVE = ['search_knowledge_base', 'show_callout', 'show_checklist', 'show_choices', 'show_code_snippet', 'show_comparison', 'show_contact_options', 'show_diagram', 'show_key_facts', 'show_link_card', 'show_steps', 'show_table', 'show_timeline']

    it('on a plan that includes them, adds the thirteenth tool and tells the assistant about it', async () => {
      h.orgHasFeature.mockResolvedValue(true)
      const res = await callRoute('follow ups on')
      await drain(res)
      const config = h.agentConfigs[0]
      expect(Object.keys(config.tools).sort()).toEqual([...TWELVE, 'show_follow_ups'].sort())
      expect(config.instructions).toContain('show_follow_ups')
      expect(h.orgHasFeature).toHaveBeenCalledWith(77, 'white_label_widget')
    })

    it('without the plan, never registers the tool or mentions it in the instructions', async () => {
      h.orgHasFeature.mockResolvedValue(false)
      const res = await callRoute('no plan')
      await drain(res)
      const config = h.agentConfigs[0]
      expect(Object.keys(config.tools)).not.toContain('show_follow_ups')
      expect(config.instructions).not.toContain('show_follow_ups')
    })

    it('with the owner switch off, never registers the tool even on the plan', async () => {
      h.orgHasFeature.mockResolvedValue(true)
      h.getOrgByWidgetToken.mockResolvedValue({
        id: 77,
        name: 'Acme',
        widget_token: VALID_TOKEN,
        widget_appearance: { followUpsEnabled: false },
      })
      const res = await callRoute('switched off')
      await drain(res)
      const config = h.agentConfigs[0]
      expect(Object.keys(config.tools)).not.toContain('show_follow_ups')
      expect(config.instructions).not.toContain('show_follow_ups')
    })
  })

  it('allows a URL from the KB context through show_link_card and refuses one that is not', async () => {
    h.getWidgetKBContext.mockResolvedValueOnce({ articles: KB, matched: true })
    const res = await callRoute('billing link question')
    await drain(res)
    const config = h.agentConfigs[0]
    // The context placed in the instructions is the same text the tools check.
    expect(config.instructions).toContain('https://docs.acme.test/billing')

    const allowed = await config.tools.show_link_card.execute(
      { title: 'Billing', url: 'https://docs.acme.test/billing' },
      {}
    )
    expect(allowed).toMatchObject({ ok: true, data: { url: 'https://docs.acme.test/billing' } })

    const invented = await config.tools.show_link_card.execute(
      { title: 'Other', url: 'https://elsewhere.example/login' },
      {}
    )
    expect(invented).toEqual({ ok: false })
  })

  it('keeps only contact values present in the KB context', async () => {
    h.getWidgetKBContext.mockResolvedValueOnce({ articles: KB, matched: true })
    const res = await callRoute('contact question')
    await drain(res)
    const result = await h.agentConfigs[0].tools.show_contact_options.execute(
      {
        message: 'Reach us',
        options: [
          { kind: 'email', label: 'Email', value: 'help@acme.test' },
          { kind: 'email', label: 'Other', value: 'other@elsewhere.example' },
        ],
      },
      {}
    )
    expect(result.ok).toBe(true)
    expect(result.data.options).toEqual([expect.objectContaining({ value: 'help@acme.test' })])
  })

  it('refuses every link when no context was retrieved', async () => {
    const res = await callRoute('no context question')
    await drain(res)
    const result = await h.agentConfigs[0].tools.show_link_card.execute(
      { title: 'Billing', url: 'https://docs.acme.test/billing' },
      {}
    )
    expect(result).toEqual({ ok: false })
  })
})

describe('widget chat route: both per-token rate-limit counters are always charged', () => {
  const tokenKey = `widget-token:${VALID_TOKEN}`
  const ipKey = `widget-ip:${VALID_TOKEN}:203.0.113.9`
  const calledKeys = () => h.rateLimitShared.mock.calls.map((c) => c[0] as string)

  it('charges the ip counter and returns 429 even when the token counter is not ok', async () => {
    h.rateLimitShared.mockImplementation(async (key: string) => ({ ok: key !== tokenKey }))
    const res = await callRoute('rl token')
    expect(res.status).toBe(429)
    expect(calledKeys()).toContain(tokenKey)
    expect(calledKeys()).toContain(ipKey)
    expect(h.getOrgByWidgetToken).not.toHaveBeenCalled()
    expect(h.reserveGeneration).not.toHaveBeenCalled()
  })

  it('charges the token counter and returns 429 when only the ip counter is not ok', async () => {
    h.rateLimitShared.mockImplementation(async (key: string) => ({ ok: key !== ipKey }))
    const res = await callRoute('rl ip')
    expect(res.status).toBe(429)
    expect(calledKeys()).toContain(tokenKey)
    expect(calledKeys()).toContain(ipKey)
    expect(h.reserveGeneration).not.toHaveBeenCalled()
  })
})

describe('widget chat route: timing log', () => {
  const timingCalls = () => h.loggerInfo.mock.calls.filter((c) => c[0] === 'widget chat timing')

  it('emits exactly one timing line with numeric prepMs and ttftMs for a streamed answer', async () => {
    h.streamChunks = [textDelta('Hel'), textDelta('lo'), textDelta('!')]
    const res = await callRoute('timing question')
    await drain(res)
    const calls = timingCalls()
    expect(calls).toHaveLength(1)
    const fields = calls[0][1]
    expect(fields.orgId).toBe(77)
    expect(typeof fields.prepMs).toBe('number')
    expect(typeof fields.ttftMs).toBe('number')
    expect(Number.isFinite(fields.prepMs)).toBe(true)
    expect(fields.prepMs).toBeGreaterThanOrEqual(0)
    expect(fields.ttftMs).toBeGreaterThanOrEqual(fields.prepMs)
  })

  it('emits no timing line when the stream carries no text', async () => {
    h.streamChunks = [{ type: 'finish', payload: { stepResult: {} }, runId: 'r', from: 'AGENT' }]
    const res = await callRoute('silent question')
    await drain(res)
    expect(timingCalls()).toHaveLength(0)
  })
})

describe('widget chat route: source links under the reply', () => {
  const FINISH = { type: 'finish', payload: { stepResult: {} }, runId: 'r', from: 'AGENT' }
  const ARTICLES = [
    { summary: 'Reset your password', answer: 'Use the reset link.', articleId: 11 },
    { summary: 'Sign-in help', answer: 'Check your email.', articleId: 12 },
  ]
  const LINKS = [{ title: 'Reset your password', url: 'https://docs.acme.test/reset' }]
  const orgWith = (appearance: Record<string, unknown>) =>
    h.getOrgByWidgetToken.mockResolvedValue({ id: 77, name: 'Acme', widget_token: VALID_TOKEN, widget_appearance: appearance })

  beforeEach(() => {
    h.getWidgetKBContext.mockResolvedValue({ articles: ARTICLES, matched: true })
    h.findSourceLinks.mockResolvedValue(LINKS)
    h.streamChunks = [textDelta('Use the reset link.'), FINISH]
  })

  it('switched on, on a plan that includes it: adds the links for the supplied articles, in order, at the end of the reply', async () => {
    h.orgHasFeature.mockResolvedValue(true)
    orgWith({ followUpsEnabled: true, sourceLinksEnabled: true })
    const body = await (await callRoute('how do I reset my password?')).text()
    expect(h.findSourceLinks).toHaveBeenCalledWith(77, [11, 12])
    expect(h.orgHasFeature).toHaveBeenCalledWith(77, 'white_label_widget')
    expect(body).toContain('show_sources')
    expect(body).toContain('https://docs.acme.test/reset')
    // After the reply's text, as the last thing in it.
    expect(body.indexOf('Use the reset link.')).toBeLessThan(body.indexOf('show_sources'))
  })

  it('never tells the assistant about it: it is not one of its tools and not in its instructions', async () => {
    h.orgHasFeature.mockResolvedValue(true)
    orgWith({ followUpsEnabled: true, sourceLinksEnabled: true })
    await drain(await callRoute('how do I reset my password?'))
    const config = h.agentConfigs[0]
    expect(Object.keys(config.tools)).not.toContain('show_sources')
    expect(config.instructions).not.toContain('show_sources')
  })

  it('switched off (the default), adds nothing and never looks anything up', async () => {
    h.orgHasFeature.mockResolvedValue(true)
    orgWith({ followUpsEnabled: true, sourceLinksEnabled: false })
    const body = await (await callRoute('how do I reset my password?')).text()
    expect(h.findSourceLinks).not.toHaveBeenCalled()
    expect(body).not.toContain('show_sources')
  })

  it('without the plan, adds nothing even when the switch is on', async () => {
    h.orgHasFeature.mockResolvedValue(false)
    orgWith({ followUpsEnabled: true, sourceLinksEnabled: true })
    const body = await (await callRoute('how do I reset my password?')).text()
    expect(h.findSourceLinks).not.toHaveBeenCalled()
    expect(body).not.toContain('show_sources')
  })

  it('includes the articles the assistant found with its own search during the reply, and skips any without an id', async () => {
    h.orgHasFeature.mockResolvedValue(true)
    orgWith({ followUpsEnabled: true, sourceLinksEnabled: true })
    h.getWidgetKBContext
      .mockResolvedValueOnce({ articles: ARTICLES, matched: true })
      .mockResolvedValue({
        articles: [
          { summary: 'Team plan price', answer: '$149 a month.', articleId: 13 },
          { summary: 'No stored article', answer: 'Something else.' },
        ],
        matched: true,
      })
    h.searches = ['Team plan price']
    await drain(await callRoute('how do I reset my password?'))
    expect(h.findSourceLinks).toHaveBeenCalledTimes(1)
    expect(h.findSourceLinks).toHaveBeenCalledWith(77, [11, 12, 13])
  })

  it('still answers, without links, when the plan lookup fails and follow-ups are off', async () => {
    // With follow-ups off, the source-links check is the only plan lookup that
    // could fail the turn; a failure must count as "off", not break the reply.
    h.orgHasFeature.mockRejectedValue(new Error('billing lookup down'))
    orgWith({ followUpsEnabled: false, sourceLinksEnabled: true })
    const body = await (await callRoute('how do I reset my password?')).text()
    expect(body).toContain('Use the reset link.')
    expect(body).not.toContain('show_sources')
    expect(h.findSourceLinks).not.toHaveBeenCalled()
  })

  it('adds no row when none of the articles has a page to link to', async () => {
    h.orgHasFeature.mockResolvedValue(true)
    orgWith({ followUpsEnabled: true, sourceLinksEnabled: true })
    h.findSourceLinks.mockResolvedValue([])
    const body = await (await callRoute('how do I reset my password?')).text()
    expect(h.findSourceLinks).toHaveBeenCalled()
    expect(body).not.toContain('show_sources')
  })
})
