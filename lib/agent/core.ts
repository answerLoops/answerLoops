import { Agent } from '@mastra/core/agent'
import type { MastraModelConfig } from '@mastra/core/llm'
import { chatModel, DEFAULT_CHAT_MODEL, NoAIProviderConfiguredError } from '@/lib/ai/models'
import { aiUnavailableMessage } from '@/lib/ai/errors'
import { embedText } from '@/lib/ai/embed'
import { searchArticles, getKBContext } from '@/lib/db/queries/kb'
import { ANSWER_CONTEXT_ARTICLES } from '@/lib/kb/answer-context'
import { referenceMessage } from '@/lib/ai/reference-block'
import { getLatestFAQ } from '@/lib/db/queries/faq'
import { getCanaryArticleTitles, listCanariesWithResults } from '@/lib/db/queries/kb-canaries'
import { getTickets, encodeTicketCursor, decodeTicketCursor } from '@/lib/db/queries/tickets'
import { processCommunityMessage } from '@/lib/ingest/pipeline'
import { assessAnswer, shouldAutoDeflect } from '@/lib/ai/assess'
import { reserveGeneration, commitDeflection } from '@/lib/billing/usage'
import { logger } from '@/lib/logger'
import { countArticleUsage, newAnswerId, recordAnswerSources } from '@/lib/kb/usage'
import { scheduleSourceSupport } from '@/lib/kb/support/runner'
import { classifyQuestion, isNotKBAnswerable, notAnswerableReply } from '@/lib/ai/answerable'
import { deferAfterResponse } from '@/lib/after-response'
import { captureUnansweredQuestion } from '@/lib/kb/review-capture'
import type { PriorAnswer, TicketStatus, Priority, TicketCategory } from '@/types'

/**
 * Core agent-facing business logic — the actual implementation behind both
 * the MCP server (lib/mcp/tools.ts) and the REST Agent API
 * (app/api/v1/agent/*). Each surface only differs in how a request is shaped
 * in/out (JSON-RPC tool call vs. plain REST JSON); the underlying pipeline
 * calls, validation, and error messages must stay identical between them —
 * hence a single implementation here that both wrap, rather than two
 * parallel copies that can silently drift.
 */

const MOD = 'agent/core'

// Response payloads are capped — a caller pays per token on its own end,
// and an unbounded ticket/KB dump is a cost footgun for them (and a way to
// accidentally exfiltrate an org's entire dataset in one call).
export const MAX_RESULTS = 20

// Caps free-text inputs that feed an embedding or LLM call directly — the
// rate limiter caps request *count*, not per-request size, so an uncapped
// query/question is a way to run up real token cost in a single call.
const MAX_QUERY_LEN = 2000

const MAX_IDEMPOTENCY_KEY_LEN = 200

export const TICKET_STATUSES = ['open', 'in_progress', 'resolved', 'closed', 'duplicate'] as const
export const PRIORITIES = ['critical', 'high', 'medium', 'low'] as const
export const CATEGORIES = ['bug', 'feature_request', 'documentation', 'how_to', 'general_question'] as const

type CoreResult<T> = { ok: true; data: T } | { ok: false; error: string }

function ok<T>(data: T): CoreResult<T> {
  return { ok: true, data }
}

function err<T>(error: string): CoreResult<T> {
  return { ok: false, error }
}

/**
 * Clamps a caller-supplied limit to [1, MAX_RESULTS]. Anything non-numeric,
 * fractional-weird, zero, or negative falls back to the default — a negative
 * value would otherwise flow into SQL LIMIT and throw.
 */
export function clampLimit(value: unknown, defaultLimit: number): number {
  const n = Math.floor(Number(value))
  if (!Number.isFinite(n) || n < 1) return defaultLimit
  return Math.min(n, MAX_RESULTS)
}

/**
 * Returns the value if it's one of the allowed enum members, undefined if the
 * caller omitted it, and null if they sent something invalid. The DB layer
 * parameterizes everything so an arbitrary string is not injectable, but
 * silently filtering on a nonsense value returns misleading empty results —
 * reject it instead.
 */
export function parseEnumArg<T extends string>(value: unknown, allowed: readonly T[]): T | undefined | null {
  if (value === undefined) return undefined
  return typeof value === 'string' && (allowed as readonly string[]).includes(value) ? (value as T) : null
}

// ── search_kb ────────────────────────────────────────────────────────────

interface SearchKbResult {
  question: string
  answer: string
  score: number
}

export async function searchKbCore(orgId: number, args: Record<string, unknown>): Promise<CoreResult<SearchKbResult[]>> {
  const query = typeof args.query === 'string' ? args.query.trim() : ''
  if (!query) return err('query is required')
  if (query.length > MAX_QUERY_LEN) return err(`query must be ${MAX_QUERY_LEN} characters or fewer`)
  const limit = clampLimit(args.limit, 5)

  let vector: number[]
  try {
    vector = await embedText(query, orgId)
  } catch (e) {
    if (e instanceof NoAIProviderConfiguredError) {
      return err(aiUnavailableMessage(e, 'No AI provider configured for this org — connect one in Settings → AI Model.'))
    }
    throw e
  }
  const results = await searchArticles(vector, limit, orgId)
  return ok(results.map((r) => ({ question: r.question, answer: r.answer, score: Number(r.score.toFixed(3)) })))
}

// ── get_faq ──────────────────────────────────────────────────────────────

interface FaqResult {
  message?: string
  week_start?: string
  week_end?: string
  ticket_count?: number
  content?: string
}

export async function getFaqCore(orgId: number): Promise<CoreResult<FaqResult>> {
  const faq = await getLatestFAQ(orgId)
  if (!faq) return ok({ message: 'No FAQ has been published for this organization yet.' })
  return ok({
    week_start: faq.week_start,
    week_end: faq.week_end,
    ticket_count: faq.ticket_count,
    content: faq.content,
  })
}

// ── get_canaries ─────────────────────────────────────────────────────────

export interface CanaryReport {
  id: number
  question: string
  must_include: string[]
  must_not_include: string[]
  note: string | null
  /** 'not_checked' until a check has run; 'edited' when the canary changed after its last check. */
  status: 'passing' | 'failing' | 'could_not_check' | 'not_checked' | 'edited'
  last_result: {
    outcome: 'pass' | 'fail' | 'error'
    checked_at: string
    missing: string[]
    stale: { phrase: string; article_id: number; article_title: string | null }[]
    article_ids: number[]
  } | null
}

export interface CanariesResult {
  summary: { total: number; passing: number; failing: number; could_not_check: number; not_checked: number; edited: number }
  latest_run: {
    trigger: 'sync' | 'embedding_change' | 'manual'
    status: 'running' | 'completed' | 'skipped' | 'failed'
    skip_reason: string | null
    total: number
    passed: number
    failed: number
    errored: number
    started_at: string
    finished_at: string | null
  } | null
  canaries: CanaryReport[]
}

/**
 * The workspace's canary questions with each one's latest result, so an agent
 * can check whether a docs change landed: after a sync, every canary should be
 * passing. Read-only; checks run after syncs and from the dashboard.
 */
export async function getCanariesCore(orgId: number): Promise<CoreResult<CanariesResult>> {
  const { canaries, latestRun } = await listCanariesWithResults(orgId)
  const titles = await getCanaryArticleTitles(
    orgId,
    canaries.flatMap((c) => c.lastResult?.stale.map((s) => s.articleId) ?? [])
  )
  const summary = { total: canaries.length, passing: 0, failing: 0, could_not_check: 0, not_checked: 0, edited: 0 }
  const reports = canaries.map((c): CanaryReport => {
    const r = c.lastResult
    const status: CanaryReport['status'] = !r
      ? 'not_checked'
      : r.editedSince
        ? 'edited'
        : r.outcome === 'pass'
          ? 'passing'
          : r.outcome === 'fail'
            ? 'failing'
            : 'could_not_check'
    summary[status]++
    return {
      id: c.id,
      question: c.question,
      must_include: c.mustInclude,
      must_not_include: c.mustNotInclude,
      note: c.note,
      status,
      last_result: r
        ? {
            outcome: r.outcome,
            checked_at: r.checkedAt,
            missing: r.missing,
            stale: r.stale.map((s) => ({ phrase: s.phrase, article_id: s.articleId, article_title: titles[s.articleId] ?? null })),
            article_ids: r.articleIds,
          }
        : null,
    }
  })
  return ok({
    summary,
    latest_run: latestRun
      ? {
          trigger: latestRun.trigger,
          status: latestRun.status,
          skip_reason: latestRun.skipReason,
          total: latestRun.total,
          passed: latestRun.passed,
          failed: latestRun.failed,
          errored: latestRun.errored,
          started_at: latestRun.startedAt,
          finished_at: latestRun.finishedAt,
        }
      : null,
    canaries: reports,
  })
}

// ── get_tickets ──────────────────────────────────────────────────────────

interface TicketSummary {
  id: number
  content: string
  category: string | null
  priority: string
  status: string
  ai_summary: string | null
  created_at: string
}

interface TicketsPage {
  tickets: TicketSummary[]
  /** Pass back as `cursor` to fetch the next page; null once there isn't one. */
  next_cursor: string | null
}

export async function getTicketsCore(orgId: number, args: Record<string, unknown>): Promise<CoreResult<TicketsPage>> {
  const limit = clampLimit(args.limit, 10)
  const status = parseEnumArg<TicketStatus>(args.status, TICKET_STATUSES)
  const priority = parseEnumArg<Priority>(args.priority, PRIORITIES)
  const category = parseEnumArg<TicketCategory>(args.category, CATEGORIES)
  if (status === null) return err(`status must be one of: ${TICKET_STATUSES.join(', ')}`)
  if (priority === null) return err(`priority must be one of: ${PRIORITIES.join(', ')}`)
  if (category === null) return err(`category must be one of: ${CATEGORIES.join(', ')}`)

  const cursor = decodeTicketCursor(args.cursor)
  if (cursor === null) return err('cursor is invalid or malformed')

  // Fetch one row past the page so whether another page follows is known
  // without a second round trip or a separate COUNT query.
  const rows = await getTickets({ status, priority, category }, orgId, limit + 1, cursor)
  const hasMore = rows.length > limit
  const page = hasMore ? rows.slice(0, limit) : rows
  const last = page[page.length - 1]
  const next_cursor = hasMore && last ? encodeTicketCursor({ createdAt: last.created_at, id: last.id }) : null

  return ok({
    tickets: page.map((t) => ({
      id: t.id,
      content: t.content,
      category: t.category,
      priority: t.priority,
      status: t.status,
      ai_summary: t.ai_summary,
      created_at: t.created_at,
    })),
    next_cursor,
  })
}

// ── create_ticket ────────────────────────────────────────────────────────

interface CreateTicketResult {
  ticket_id: number
  duplicate: boolean
}

interface CreateTicketOpts {
  /**
   * Namespaces idempotency-key-derived messageIds and the authorId so the
   * MCP and REST surfaces can never collide with each other even if a
   * client somehow reused the same idempotencyKey against both — and, more
   * importantly, so refactoring this logic out of lib/mcp/tools.ts never
   * changes the messageId an existing MCP client's stored idempotencyKey
   * derives to (that would silently break its retry-dedup and mint a
   * duplicate ticket the first time it retried post-refactor).
   */
  idPrefix: string
  defaultAuthorName: string
}

export async function createTicketCore(
  orgId: number,
  args: Record<string, unknown>,
  opts: CreateTicketOpts
): Promise<CoreResult<CreateTicketResult>> {
  const content = typeof args.content === 'string' ? args.content.trim() : ''
  if (!content) return err('content is required')
  if (content.length > 4000) return err('content must be 4000 characters or fewer')
  const authorName = typeof args.authorName === 'string' && args.authorName.trim() ? args.authorName.trim() : opts.defaultAuthorName

  const idempotencyKey = typeof args.idempotencyKey === 'string' ? args.idempotencyKey.trim() : ''
  if (idempotencyKey.length > MAX_IDEMPOTENCY_KEY_LEN) {
    return err(`idempotencyKey must be ${MAX_IDEMPOTENCY_KEY_LEN} characters or fewer`)
  }
  // The pipeline's dedup gate is keyed on messageId (getTicketBySourceMessageId).
  // Without a caller-supplied key, every retry mints a fresh random id and the
  // gate can never fire — a client retrying on timeout opens duplicate tickets
  // and pays for duplicate AI triage. Deriving messageId from the caller's key
  // (namespaced by org, so orgs can't collide with each other's keys) makes
  // retries land on the same ticket instead.
  const messageId = idempotencyKey
    ? `${opts.idPrefix}-${orgId}-${idempotencyKey}`
    : `${opts.idPrefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  const result = await processCommunityMessage(
    {
      messageId,
      content,
      authorId: `${opts.idPrefix}:${orgId}`,
      authorName,
      channelId: messageId,
      // Both the MCP tool call and the REST endpoint are the same access
      // class from the dashboard's point of view — an API caller, not a
      // human on a chat channel — so both are tagged the existing 'mcp'
      // source_platform rather than adding a new enum value + ticket-badge
      // variant for a distinction that isn't visible/actionable to staff.
      // The authorId prefix (opts.idPrefix, above) still distinguishes which
      // surface actually created the ticket for anyone querying the DB
      // directly.
      platform: 'mcp',
      // Unlike a live webhook, the API caller has no acknowledgement latency
      // requirement and expects the created ticket to include its AI draft.
      waitForEnrichment: true,
    },
    orgId
  )
  return ok({ ticket_id: result.ticket_id, duplicate: result.duplicate ?? false })
}

// ── generate_answer ──────────────────────────────────────────────────────

interface GenerateAnswerResult {
  answer: string
  confidence: number
  answered_fully: boolean
  high_confidence: boolean
  /**
   * What kind of message the question is, from the same triage step tickets
   * get; null when classification failed. For 'bug' and 'feature_request' no
   * answer is generated, so a caller can branch on it (for example by opening a
   * ticket with create_ticket).
   */
  category: TicketCategory | null
}

export async function generateAnswerCore(
  orgId: number,
  args: Record<string, unknown>,
  keyId?: number | null
): Promise<CoreResult<GenerateAnswerResult>> {
  const question = typeof args.question === 'string' ? args.question.trim() : ''
  if (!question) return err('question is required')
  if (question.length > MAX_QUERY_LEN) return err(`question must be ${MAX_QUERY_LEN} characters or fewer`)

  // Both ceilings are checked and the usage row written in one locked
  // transaction before any model work starts. Checking first and recording
  // afterwards let concurrent callers all pass a limit they had collectively
  // already reached, and left in-flight calls invisible to each other.
  //
  // Two ceilings, because only high-confidence generations bill as
  // deflections: without the attempt ceiling, a caller whose answers never
  // clear the confidence bar could run embedding + LLM calls indefinitely
  // without moving the billed counter.
  const reservation = await reserveGeneration(orgId, keyId)

  if (!reservation.granted && reservation.reason === 'deflection-limit') {
    const { used, limit } = reservation
    return err(`Monthly deflection limit reached (${used}/${limit}). Upgrade the plan or wait for the next billing cycle before calling generate_answer again.`)
  }

  if (!reservation.granted && reservation.reason === 'budget-limit') {
    return err('Monthly overage budget reached. A workspace owner can raise the budget, turn off the stop or add a card on the Billing page, or wait for the next billing cycle.')
  }

  if (!reservation.granted && reservation.reason === 'trial-limit') {
    return err('Trial reply limit reached. Choose a plan on the Billing page to keep answering.')
  }

  if (!reservation.granted) {
    const attempts = { used: reservation.used, limit: reservation.limit }
    // Logged at warn because the multiplier behind this ceiling is a judgement
    // call, not a measured one. If real orgs start tripping it, that's the
    // signal to check their high-confidence hit rate in api_generations and
    // retune GENERATION_ATTEMPT_MULTIPLIER — a legitimate org with a thin KB
    // has a low hit rate through no fault of its own, and should not be
    // blocked while still under the deflection allowance it pays for.
    logger.warn('generate_answer attempt limit reached', {
      module: MOD,
      orgId,
      keyId,
      used: attempts.used,
      limit: attempts.limit,
    })
    if (reservation.trial) {
      return err('Monthly generate_answer call limit reached. This counts every call, including low-confidence ones. Choose a plan on the Billing page to keep answering.')
    }
    return err(`Monthly generate_answer call limit reached (${attempts.used}/${attempts.limit}). This counts every call, including low-confidence ones that aren't billed as deflections. Upgrade the plan or wait for the next billing cycle.`)
  }

  let text: string
  let groundingContext: PriorAnswer[] = []
  // What the draft was written from, handed to the grading step so it can
  // check the draft against it.
  let gradingSources: { question: string; answer: string }[] = []
  // One id for this generation, so a repeat records the answer once.
  const answerId = newAnswerId()
  // Classified alongside the knowledge-base search, so it adds no wait of its
  // own. Never rejects (lib/ai/answerable.ts).
  const classified = classifyQuestion(question, orgId)
  let category: TicketCategory | null = null
  // The question's embedding, kept so an unanswered question can be queued for
  // review without embedding it a second time. Always set by the time the
  // answer exists: a failed embedding throws out of the call before then.
  let questionVector: number[] = []
  try {
    const vector = await embedText(question, orgId)
    questionVector = vector
    const priorAnswers = await getKBContext(vector, ANSWER_CONTEXT_ARTICLES, orgId)
    category = await classified
    // Bug reports and feature requests are not answered from the knowledge
    // base, matching the ticket pipeline: the fix or feature may not exist
    // yet, so a confident answer would mislead. Nothing is generated, so no
    // answer is recorded and the call stays an unbilled attempt.
    if (isNotKBAnswerable(category)) {
      logger.info('generate_answer declined a bug report or feature request', { module: MOD, orgId, keyId, category })
      return ok({
        answer: notAnswerableReply(category, 'agent_api'),
        confidence: 0,
        answered_fully: false,
        high_confidence: false,
        category,
      })
    }
    groundingContext = priorAnswers
    gradingSources = priorAnswers.map((p) => ({ question: p.summary, answer: p.answer }))
    // Knowledge base text goes in a user message ahead of the question, never
    // in the system instructions, so it is read as material to answer from.
    const messages = [
      ...(priorAnswers.length
        ? [referenceMessage(
            'Prior resolved answers for similar questions — prefer reusing these.',
            priorAnswers.map((p) => ({ question: p.summary, answer: p.answer }))
          )]
        : []),
      { role: 'user' as const, content: question },
    ]

    // Agent instantiated per-call — see lib/ai/agent.ts for why (model is
    // resolved per-org/per-purpose, so no single instance is valid across orgs).
    const answerAgent = new Agent({
      id: 'generate-answer-agent',
      name: 'generate-answer-agent',
      instructions: `You are a technical support agent. Answer the user's last message using the knowledge base reference material in the conversation, if any. Do not invent product-specific details not present in that material — if it doesn't cover the question, say so honestly instead of guessing. Be concise.`,
      model: (await chatModel(DEFAULT_CHAT_MODEL, orgId)) as MastraModelConfig,
    })
    const result = await answerAgent.generate(messages)
    text = result.text
  } catch (e) {
    if (e instanceof NoAIProviderConfiguredError) {
      return err(aiUnavailableMessage(e, 'No AI provider configured for this org — connect one in Settings → AI Model.'))
    }
    await recordAnswerSources({ orgId, answerId, surface: 'agent_api', outcome: 'failed', context: groundingContext })
    throw e
  }

  await countArticleUsage(orgId, groundingContext)
  await recordAnswerSources({ orgId, answerId, surface: 'agent_api', outcome: 'generated', context: groundingContext })
  // Scheduled, never awaited: runs once the response has finished and cannot
  // change the answer, its confidence or whether it is billed as a deflection.
  scheduleSourceSupport({ orgId, answerId, surface: 'agent_api', question, answer: text, context: groundingContext })

  const assessment = await assessAnswer(question, text, orgId, gradingSources).catch((e) => {
    logger.error('generate_answer assessment failed', { module: MOD, orgId, error: e })
    return { confidence: 0, answered_fully: false, language_confirmed: false, reasoning: 'Assessment failed.' }
  })

  const highConfidence = shouldAutoDeflect(assessment)

  // No article covered the question, so queue it (never the caller's identity
  // or key) for a person to turn into an article. The answer rides along only
  // when the grader judged it a full answer; otherwise the reviewer writes one.
  // Deferred until the response has gone out, so it cannot delay the caller.
  if (groundingContext.length === 0) {
    const embedding = questionVector
    deferAfterResponse(() =>
      captureUnansweredQuestion({
        orgId,
        source: 'agent_api',
        question,
        answer: assessment.answered_fully ? text : '',
        confidence: assessment.confidence,
        embedding,
      })
    )
  }

  // The row was reserved as an attempt before the model ran. Promote it now
  // that confidence is known — only high-confidence calls bill as deflections,
  // mirroring auto_deflected semantics on tickets. Neither calling surface
  // creates a ticket/ai_assessments row like every other channel does, so this
  // is the only thing that counts these calls toward the org's limit.
  if (highConfidence) {
    const billed = await commitDeflection(orgId, reservation.generationId).catch((e) => {
      logger.error('commitDeflection failed', { module: MOD, orgId, error: e })
      return false
    })
    // The org filled its remaining allowance while this call was in flight.
    // The answer still goes back — the spend is already incurred either way —
    // but it stays an unbilled attempt rather than pushing them over the plan.
    if (!billed) {
      logger.warn('generate_answer answered past the deflection allowance, unbilled', {
        module: MOD,
        orgId,
        keyId,
        generationId: reservation.generationId,
      })
    }
  }

  return ok({
    answer: text,
    confidence: Math.round(assessment.confidence * 100),
    answered_fully: assessment.answered_fully,
    high_confidence: highConfidence,
    category,
  })
}
