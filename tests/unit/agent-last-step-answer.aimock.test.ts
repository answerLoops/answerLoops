import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest'
import { LLMock } from '@copilotkit/aimock'

/**
 * runAIAgent has a limited number of model calls per draft. A model that is
 * still searching the repository on the last one used to end the run on a tool
 * call, so an empty draft was saved. The last call is now kept for the answer.
 *
 * The agent library and the wire are real here (AIMock, started in this process
 * on a free port); the database, GitHub and channels are mocked.
 */

const h = vi.hoisted(() => ({
  baseUrl: '',
  updateTicketAIDraft: vi.fn(async (..._args: unknown[]) => undefined),
  readFile: vi.fn(async () => 'export const MAX_ATTEMPTS = 8'),
}))

vi.mock('@/lib/db/queries/ai-config', () => ({
  getOrgAIConfig: async () => ({
    chat_provider: 'openai-compatible',
    chat_api_key: null,
    chat_base_url: h.baseUrl,
    chat_model: 'mock-model',
    embedding_provider: 'openai-compatible',
    embedding_api_key: null,
    embedding_base_url: h.baseUrl,
    embedding_model: 'mock-embedding',
  }),
}))
vi.mock('@/lib/github/tools', () => ({ searchCode: vi.fn(), readFile: h.readFile, listFiles: vi.fn() }))
vi.mock('@/lib/github/app', () => ({ getConfiguredRepos: vi.fn(async () => ['owner/repo']) }))
vi.mock('@/lib/db/queries/tickets', () => ({
  updateTicketAIDraft: h.updateTicketAIDraft,
  updateTicketAIDraftStatus: vi.fn(async () => undefined),
  getTicketById: vi.fn(async () => ({ ai_draft_status: 'pending' })),
  recordAnswerLoopsReply: vi.fn(async () => true),
}))
vi.mock('@/lib/db/queries/notifications', () => ({ createNotification: vi.fn(async () => undefined) }))
vi.mock('@/lib/db/queries/assessments', () => ({ saveAssessment: vi.fn(async () => undefined) }))
vi.mock('@/lib/db/queries/kb-canaries', () => ({ canaryHoldActive: vi.fn(async () => false) }))
vi.mock('@/lib/db/queries/feedback', () => ({ mapAnswerMessage: vi.fn() }))
vi.mock('@/lib/db/queries/csat', () => ({ mapCsatMessage: vi.fn() }))
vi.mock('@/lib/ai/assess', () => ({
  assessAnswer: vi.fn(async () => ({ confidence: 0.2, answered_fully: false, reasoning: 'r' })),
  shouldAutoDeflect: vi.fn(() => false),
  AUTO_DEFLECT_THRESHOLD: 0.85,
  ASSESS_MODEL: 'm',
}))
vi.mock('@/lib/channels/post-reply', () => ({ postReply: vi.fn(async () => null), postReplyToGithub: vi.fn(), sendKeepAlive: vi.fn() }))
vi.mock('@/lib/billing/usage', () => ({ reserveAutoDeflect: vi.fn() }))
vi.mock('@/lib/billing/entitlements-server', () => ({ orgHasFeature: vi.fn(async () => false) }))
vi.mock('@/lib/kb/review-capture', () => ({ captureUnansweredQuestion: vi.fn(async () => undefined) }))
vi.mock('@/lib/db/queries/integrations', () => ({ getIntegration: vi.fn(async () => ({ auto_deflect_enabled: 0 })) }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('@/lib/ai/workaround', () => ({ pickWorkaround: vi.fn(async () => null) }))
vi.mock('@/lib/kb/usage', () => ({ countArticleUsage: vi.fn(), newAnswerId: () => 'answer-id', recordAnswerSources: vi.fn() }))
vi.mock('@/lib/kb/support/runner', () => ({ scheduleSourceSupport: vi.fn() }))

const ANSWER = 'Deliveries are attempted 8 times.'
const READ = { toolCalls: [{ name: 'readFile', arguments: JSON.stringify({ path: 'src/retry.ts', repo: 'owner/repo' }) }] }

let mock: LLMock

// Loaded while the file is collected, so a cold load does not count against
// the first test's timeout.
const { runAIAgent } = await import('@/lib/ai/agent')

beforeAll(async () => {
  vi.stubEnv('DEPLOYMENT_MODE', 'self-hosted')
  mock = new LLMock({ port: 0 })

  // Keeps reading files for as long as it is allowed to call a tool.
  mock.on({ userMessage: 'CASE_KEEPS_SEARCHING', predicate: (req) => req.tool_choice === 'none' }, { content: ANSWER })
  mock.on({ userMessage: 'CASE_KEEPS_SEARCHING' }, READ)
  // Reads one file, then answers.
  mock.on({ userMessage: 'CASE_ONE_LOOKUP', hasToolResult: true }, { content: ANSWER })
  mock.on({ userMessage: 'CASE_ONE_LOOKUP' }, READ)

  h.baseUrl = `${await mock.start()}/v1`
})

afterAll(async () => {
  await mock.stop()
  vi.unstubAllEnvs()
})

beforeEach(() => vi.clearAllMocks())

const run = (question: string) =>
  runAIAgent(5, question, 'C1', [], 1, 'discord', 'how_to', [] as never, 7)

describe('runAIAgent keeps its last model call for the answer', () => {
  it('saves an answer when the model would have gone on searching', async () => {
    await run('CASE_KEEPS_SEARCHING how many attempts?')
    expect(h.updateTicketAIDraft).toHaveBeenCalledExactlyOnceWith(5, ANSWER)
    expect(h.readFile).toHaveBeenCalledTimes(4)
  })

  it('leaves a draft that finishes earlier alone', async () => {
    await run('CASE_ONE_LOOKUP how many attempts?')
    // The model named no branch, so none is passed on: GitHub then reads the default one.
    expect(h.readFile).toHaveBeenCalledExactlyOnceWith('src/retry.ts', 'owner/repo', 1, undefined)
    expect(h.updateTicketAIDraft).toHaveBeenCalledExactlyOnceWith(5, ANSWER)
  })
})
