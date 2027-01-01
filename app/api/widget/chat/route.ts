import { after } from 'next/server'
import { CopilotRuntime, BuiltInAgent, createCopilotRuntimeHandler } from '@copilotkit/runtime/v2'
import type { BuiltInAgentAISDKFactoryConfig } from '@copilotkit/runtime/v2'

// Not separately exported by the package — pulled out of the one factory
// config type that does export it, rather than duplicating its shape here.
type AgentFactoryContext = Parameters<BuiltInAgentAISDKFactoryConfig['factory']>[0]
import { Agent } from '@mastra/core/agent'
import type { MastraModelConfig } from '@mastra/core/llm'
import { chatModel, DEFAULT_FAST_MODEL, NoAIProviderConfiguredError } from '@/lib/ai/models'
import { embedQueryCached } from '@/lib/widget/embed-cache'
import { buildGenuiTools } from '@/lib/widget/genui-tools'
import { followUpsAvailable, groundFollowUps } from '@/lib/widget/follow-ups'
import { findSourceLinks, sourceLinksAvailable, withSourceLinks } from '@/lib/widget/source-links'
import { orgHasFeature } from '@/lib/billing/entitlements-server'
import { flattenMastraStream } from '@/lib/widget/mastra-stream'
import { getWidgetKBContext } from '@/lib/db/queries/kb'
import { widgetLookupText } from '@/lib/widget/lookup-text'
import { WIDGET_CONTEXT_ARTICLES } from '@/lib/widget/context-size'
import type { WidgetKBContext } from '@/types'
import { captureUnansweredQuestion } from '@/lib/kb/review-capture'
import { countArticleUsage, newAnswerId, recordAnswerSources } from '@/lib/kb/usage'
import { scheduleSourceSupport } from '@/lib/kb/support/runner'
import { getOrgByWidgetToken } from '@/lib/db/queries/widgets'
import { getWidgetChatMemory } from '@/lib/ai/memory'
import { rateLimitShared } from '@/lib/ratelimit'
import { clientIp } from '@/lib/http/client-ip'
import { verifyOriginProxy } from '@/lib/http/origin-guard'
import { verifyRenderToken, verifyTestRenderToken } from '@/lib/widget/render-token'
import { widgetApiCallRejection } from '@/lib/widget/fetch-metadata'
import { readBodyCapped } from '@/lib/http/read-body-capped'
import { reserveGeneration, commitDeflection, releaseGeneration } from '@/lib/billing/usage'
import { logger } from '@/lib/logger'
import { requestsHuman, isGreetingOrAck, type WidgetLeadCaptureMode } from '@/lib/widget/lead-capture'
import { isValidWidgetToken, isValidVisitorId, isValidTurnId } from '@/lib/widget/request-validation'
import { checkWidgetMessages, type WidgetChatMessage } from '@/lib/widget/chat-messages'
import { dailyLimitAlerts, effectiveDailyLimit, recordWidgetDailyLimitEvent, widgetUsageLimits } from '@/lib/widget/usage-limits'
import { setLeadSignal, setTurnAnswer } from '@/lib/widget/lead-signal-stash'
import { buildWidgetInstructions, widgetContactBlock } from '@/lib/widget/instructions'
import { CONTACT_LOOKUP_QUERY, contactArticlesForTurn, needsContactLookup } from '@/lib/widget/contact-context'
import { createTurnContext } from '@/lib/widget/turn-context'
import { buildSearchTool, SEARCH_TOOL_NAME } from '@/lib/widget/search-tool'
import { ToolCallFilter } from '@mastra/core/processors'
import type { WidgetAnswerScope } from '@/lib/widget/answer-scope'

const MOD = 'api/widget/chat'

// Request limits come from lib/widget/usage-limits.ts (defaults, overridable
// per instance by env var). Per visitor address and widget: one heavy visitor.
// Per widget: total load on one workspace even when addresses vary. Per
// address, whatever the request's shape: applies before anything else, since
// the per-widget limits only run once a request is a well-formed agent/run
// call with a real widgetToken, and this widget's own non-run traffic (the
// runtime's info handshake) has to fit under it too.
const MINUTE_MS = 60_000

// Each visitor message is capped well above normal chat length; the whole array is
// capped so a caller can't send thousands of messages to inflate model cost.
const MAX_MESSAGE_CHARS = 4_000
const MAX_MESSAGES = 50

// Envelope methods this widget's client uses. The runtime serves many more
// (thread, memory, inspector, transcribe, ...), none of which belong on a
// public visitor endpoint, so anything else is a 404. `agent/connect` is not
// needed: the widget drives a single run per message through useAgent and
// never opens a CopilotChat connection.
const ALLOWED_ENVELOPE_METHODS = new Set(['agent/run', 'info'])

// Per-org ceiling on widget answers, independent of the plan's monthly
// allowance (soft-cap plans keep answering past it). Bounds how much model
// spend any one org's public widget can trigger in a short period. The daily
// figure is the instance's ceiling, which the owner can lower in Settings.
const ORG_HOURLY_WINDOW_MS = 60 * MINUTE_MS
const ORG_DAILY_WINDOW_MS = 24 * 60 * MINUTE_MS

// Bounds the whole conversation the client sends, including assistant replies
// and tool results (knowledge-base search results), which have no per-message
// cap (lib/widget/chat-messages.ts). Enforced while the body streams in rather than after,
// so the cap holds regardless of what the request claims about its length.
const MAX_BODY_BYTES = 512 * 1024

// How many knowledge-base articles are put in front of the model per answer.
const MAX_CONTEXT_ARTICLES = WIDGET_CONTEXT_ARTICLES

// The per-part cap alone bounds nothing in principle — concatenated parts
// could multiply straight through it — but AG-UI messages carry a single
// `content` string, not the AI SDK's multi-part shape, so this is also the
// whole-message cap.
const MAX_QUERY_CHARS = MAX_MESSAGE_CHARS

const NO_CONTEXT: WidgetKBContext = { articles: [], matched: false }

export interface PendingRun {
  org: {
    id: number
    name: string
    widget_lead_capture_mode: WidgetLeadCaptureMode
    // What the widget may answer from, and the owner's note on tone and next
    // steps. Both come from the workspace row the token resolved to, never
    // from the request.
    widget_answer_scope: WidgetAnswerScope
    widget_guidance: string | null
    // The owner's switches for follow-up suggestions and source links (the
    // workspace row the token resolved to). Whether the plan includes them is
    // checked per run.
    widget_appearance?: { followUpsEnabled: boolean; sourceLinksEnabled?: boolean }
  }
  widgetToken: string
  // Which widget message this run answers; scopes the lead-capture signal so
  // the client's later lookup can only ever see this turn's own result.
  turnId: string
  // A member testing their own chat: answered and billed like any other, but
  // kept out of leads, flags, review capture and article usage.
  test?: boolean
  model: Awaited<ReturnType<typeof chatModel>>
  query: string
  // What the knowledge base is searched with: the query, plus the previous
  // question for a short follow-up (lib/widget/lookup-text.ts). Defaults to
  // the query.
  lookupText?: string
  visitorId: string
  reservationId: number
  // Knowledge-base retrieval, started in the onRequest hook so it overlaps
  // model resolution instead of queuing behind it. Never rejects. Absent when
  // a caller stashes a run without one (the factory then retrieves itself).
  context?: Promise<WidgetKBContext>
  // performance.now() at request arrival, for the timing log line.
  startedAt?: number
}

// One knowledge-base search for the widget. Throws on an embedding or database
// failure; the model's own searches (lib/widget/search-tool.ts) report that to
// the model as "search unavailable".
async function searchKnowledgeBase(query: string, orgId: number): Promise<WidgetKBContext> {
  const vector = await embedQueryCached(query, orgId)
  return getWidgetKBContext(vector, MAX_CONTEXT_ARTICLES, orgId)
}

// The search before the model runs is best-effort: an embedding or search
// failure means the model answers without context rather than the visitor
// seeing an error.
async function retrieveContext(query: string, orgId: number): Promise<WidgetKBContext> {
  try {
    return await searchKnowledgeBase(query, orgId)
  } catch {
    return NO_CONTEXT
  }
}

// Room for two knowledge-base searches, a refused third attempt, one card and
// the reply itself, with one step to spare. Set here rather than left to the
// library default.
const MAX_AGENT_STEPS = 6

// Validated request context, handed from the `onRequest` hook to the AI SDK
// factory below by reference (org rows and resolved model objects aren't
// JSON-serializable, so they can't ride in `forwardedProps` itself — only this
// map's key does). Entries are one-shot and self-expire so a run that never
// reaches the factory (client disconnect, runtime error before dispatch)
// can't leak.
const pendingRuns = new Map<string, PendingRun>()
export const PENDING_RUN_TTL_MS = 30_000

// Exported for direct unit testing of the stash/expiry/release logic in
// isolation — driving it through the full POST handler under fake timers
// gets tangled in CopilotKit's own RxJS-based event scheduling, which faked
// timers stall in ways unrelated to what's actually being tested here.
export function stashPendingRun(run: PendingRun): string {
  const requestId = crypto.randomUUID()
  pendingRuns.set(requestId, run)
  // The reservation is only recoverable here, at the moment expiry is known
  // to mean "never consumed" — takePendingRun's own miss branch has nothing
  // left to release by then, since the whole point of a miss is that the
  // entry (and the reservationId inside it) is already gone. Checking `has`
  // before deleting guards the ordinary case where the run completed just
  // under the wire: takePendingRun already deleted the entry, so this timeout
  // finds nothing and does not double-release a reservation that onFinish
  // (or the NoAIProviderConfiguredError branch) already resolved.
  setTimeout(() => {
    if (!pendingRuns.has(requestId)) return
    pendingRuns.delete(requestId)
    releaseGeneration(run.reservationId).catch((e) => {
      logger.error('widget chat: releasing an expired, never-dispatched reservation failed', {
        module: MOD,
        orgId: run.org.id,
        error: e,
      })
    })
  }, PENDING_RUN_TTL_MS)
  return requestId
}

export function takePendingRun(requestId: unknown): PendingRun | undefined {
  if (typeof requestId !== 'string') return undefined
  const run = pendingRuns.get(requestId)
  pendingRuns.delete(requestId)
  return run
}

interface RunAgentInputLike {
  threadId?: string
  messages?: WidgetChatMessage[]
  forwardedProps?: {
    widgetToken?: string
    renderToken?: string
    visitorId?: string
    turnId?: string
    requestId?: string
    isSelfPreview?: boolean
  }
}

interface SingleRouteEnvelope {
  method?: string
  params?: Record<string, unknown>
  body?: RunAgentInputLike
}

function rebuildRequest(request: Request, bodyText: string): Request {
  const headers = new Headers(request.headers)
  headers.set('content-type', 'application/json')
  headers.delete('content-length')
  return new Request(request.url, {
    method: request.method,
    headers,
    body: bodyText,
    signal: request.signal,
  })
}

async function validateAndPrepare(request: Request): Promise<Response | Request> {
  const startedAt = performance.now()
  // Accepts only requests that arrived through our edge proxy, before
  // clientIp() below reads the proxy-supplied client-IP header — see
  // lib/http/origin-guard.ts. No-op until ORIGIN_VERIFY_SECRET is set.
  const originRejection = verifyOriginProxy(request)
  if (originRejection) return originRejection

  // Only the widget panel calls this route, with fetch() from its own page,
  // so a browser reports it as same-origin. See lib/widget/fetch-metadata.ts.
  const callRejection = widgetApiCallRejection(request)
  if (callRejection) return callRejection

  // Read (and cap) the body directly rather than via request.clone(): Node's
  // fetch implements clone() by tee()-ing the stream, and canceling one
  // branch — which readBodyCapped does once the cap trips — blocks forever
  // waiting on the other, unread branch. Reading the original once and
  // rebuilding the outgoing Request from that text avoids the tee() entirely
  // and is also simply the request body, so nothing downstream needs it.
  const raw = await readBodyCapped(request, MAX_BODY_BYTES)
  if (raw === null) return new Response('Request body too large', { status: 413 })

  // Every request pays this toll before anything about its shape is trusted
  // — including malformed JSON and non-"agent/run" methods, both of which
  // skip the widgetToken-keyed limits below. Without this, any request that
  // simply doesn't look like a chat run reaches the CopilotKit runtime with
  // no rate limiting at all.
  const ip = clientIp(request)
  const limits = widgetUsageLimits()
  const globalIpLimit = await rateLimitShared(`widget-any:${ip}`, limits.perAddressPerMinute, MINUTE_MS)
  if (!globalIpLimit.ok) {
    return new Response('Too many requests', { status: 429 })
  }

  let envelope: SingleRouteEnvelope
  try {
    envelope = JSON.parse(raw || '{}')
  } catch {
    return new Response('Invalid JSON', { status: 400 })
  }

  // Only the methods this widget's client issues reach the runtime; the rest
  // of its surface is not served here. `info` passes through as-is. The
  // original request's body is already consumed above, so it still has to be
  // a fresh Request built from the text just read, not `request` itself. The
  // global IP limit above applies to both.
  if (typeof envelope.method !== 'string' || !ALLOWED_ENVELOPE_METHODS.has(envelope.method)) {
    return new Response('Not found', { status: 404 })
  }
  if (envelope.method !== 'agent/run') return rebuildRequest(request, raw)

  const body = envelope.body
  const widgetToken = body?.forwardedProps?.widgetToken
  const visitorId = body?.forwardedProps?.visitorId
  const messages = body?.messages

  if (!isValidWidgetToken(widgetToken)) {
    return new Response('Missing widgetToken', { status: 400 })
  }
  if (!isValidVisitorId(visitorId)) {
    return new Response('Missing visitorId', { status: 400 })
  }

  // Identifies this message for the lead-capture signal (see
  // lib/widget/lead-signal-stash.ts). A page opened before the widget sent one
  // falls into a shared 'legacy' id, which only affects which stash entry it
  // reads back, never what it is allowed to do.
  const turnId = isValidTurnId(body?.forwardedProps?.turnId) ? body.forwardedProps.turnId : 'legacy'

  // The render token is minted only by a panel page render that passed the
  // allowed-domains check (lib/widget/origin.ts), so a reply is generated only
  // for a visitor of a site the owner listed. See lib/widget/render-token.ts.
  const renderToken = body?.forwardedProps?.renderToken
  const test = !verifyRenderToken(renderToken, widgetToken, ip)
  if (test && !verifyTestRenderToken(renderToken, widgetToken, ip)) {
    return new Response('Forbidden', { status: 403 })
  }
  if (!Array.isArray(messages) || messages.length === 0) {
    return new Response('Missing messages', { status: 400 })
  }
  if (messages.length > MAX_MESSAGES) {
    return new Response('Too many messages', { status: 400 })
  }
  const history = checkWidgetMessages(messages, MAX_MESSAGE_CHARS)
  if (!history.ok) {
    return new Response(history.error, { status: 400 })
  }

  // Independent counters, so checked concurrently — both are always charged,
  // which can only make the limits stricter, never looser.
  const [tokenLimit, ipLimit] = await Promise.all([
    rateLimitShared(`widget-token:${widgetToken}`, limits.perWidgetPerMinute, MINUTE_MS),
    rateLimitShared(`widget-ip:${widgetToken}:${ip}`, limits.perVisitorPerMinute, MINUTE_MS),
  ])
  if (!tokenLimit.ok) {
    return new Response('Too many requests', { status: 429 })
  }
  if (!ipLimit.ok) {
    return new Response('Too many requests', { status: 429 })
  }

  const org = await getOrgByWidgetToken(widgetToken)
  if (!org) {
    return new Response('Invalid widget token', { status: 404 })
  }

  const dailyLimit = effectiveDailyLimit(org.widget_daily_answer_limit, limits.perWorkspacePerDay)
  const [orgHourly, orgDaily] = await Promise.all([
    // Tests are counted apart, so they never use up what visitors are allowed.
    rateLimitShared(`widget-${test ? 'test-' : ''}org-hour:${org.id}`, limits.perWorkspacePerHour, ORG_HOURLY_WINDOW_MS),
    rateLimitShared(`widget-${test ? 'test-' : ''}org-day:${org.id}`, dailyLimit, ORG_DAILY_WINDOW_MS),
  ])
  // Record that the day's count is at or past 80% of the limit, and at or past
  // the limit, for the next daily email. Each kind is stored once per counter
  // window, so a lowered limit or a run of refused requests repeats nothing.
  // After the response, so the visitor never waits on it; it never throws.
  const dailyAlerts = test ? [] : dailyLimitAlerts(orgDaily.count, dailyLimit)
  if (dailyAlerts.length > 0) {
    const windowResetAt = orgDaily.resetAt
    after(async () => {
      for (const kind of dailyAlerts) await recordWidgetDailyLimitEvent(org.id, kind, dailyLimit, windowResetAt)
    })
  }
  if (!orgHourly.ok || !orgDaily.ok) {
    return new Response('Too many requests', { status: 429 })
  }

  // Sent by the panel: this request is same-origin to us from inside the
  // iframe (see the note below), so the page render in
  // app/widget/[widgetToken]/page.tsx is what knows whether the embedding page
  // is the org's own instance, and it forwards that here. It only chooses
  // which configuration message is shown when no AI provider is set up.
  const isSelfPreview = body?.forwardedProps?.isSelfPreview === true

  // No Origin header check against the allowed domains here: this request is
  // made from inside our own iframe, so it is same-origin to us and its Origin
  // header is our own hostname. The allowed-domains list is checked at the
  // iframe navigation instead (see app/widget/[widgetToken]/page.tsx) and
  // carried forward to this call by the renderToken check above. The browser's
  // fetch metadata for this request is checked at the top of
  // validateAndPrepare (lib/widget/fetch-metadata.ts).

  const lastUserMsg = [...messages].reverse().find((m) => m.role === 'user')
  // A user message's content is always a string once checkWidgetMessages passed.
  const query = typeof lastUserMsg?.content === 'string' ? lastUserMsg.content : ''
  if (!query.trim()) {
    return new Response('No valid messages', { status: 400 })
  }
  if (query.length > MAX_QUERY_CHARS) {
    return new Response('Message too long', { status: 400 })
  }

  // Reserved before any model work starts — same atomic quota path as
  // generate_answer (MCP/Agent API). The per-token and per-address rate
  // limits above bound how fast replies are requested; this reservation
  // counts each reply against the workspace's monthly reply allowance.
  const reservation = await reserveGeneration(org.id)
  if (!reservation.granted) {
    return new Response('Monthly usage limit reached', { status: 402 })
  }

  // Retrieval starts only now that the quota slot is granted, so a request
  // that would be refused never spends an embedding call. It runs alongside
  // model resolution: the two are independent and both sit before the first
  // token.
  const lookupText = widgetLookupText(messages)
  const context = retrieveContext(lookupText, org.id)

  let model: Awaited<ReturnType<typeof chatModel>>
  try {
    model = await chatModel(DEFAULT_FAST_MODEL, org.id)
  } catch (e) {
    // Reached the reservation but never the model, so the attempt isn't real
    // usage — give the slot back rather than charging the org for its own
    // misconfiguration on every visitor request.
    await releaseGeneration(reservation.generationId)
    if (e instanceof NoAIProviderConfiguredError) {
      logger.warn('widget chat: no AI provider configured', { module: MOD, orgId: org.id })
      // Customer-facing surface — a generic message, not the org-owner-facing
      // "connect a provider" instruction, which would only confuse an end user.
      // isSelfPreview swaps in the specific message when the org owner is
      // testing their own instance (Settings preview, self-host localhost) —
      // never for a real visitor on a customer's site.
      const message = isSelfPreview
        ? 'This workspace has no AI provider connected yet. Add one in Settings → AI Model to test AI Chat.'
        : 'This assistant is temporarily unavailable. Please contact support directly.'
      return new Response(message, { status: 503 })
    }
    throw e
  }

  const requestId = stashPendingRun({
    org,
    widgetToken,
    turnId,
    test,
    model,
    query,
    lookupText,
    visitorId,
    reservationId: reservation.generationId,
    context,
    startedAt,
  })

  const rewritten: SingleRouteEnvelope = {
    ...envelope,
    body: {
      ...body,
      forwardedProps: { ...body?.forwardedProps, requestId },
    },
  }
  return rebuildRequest(request, JSON.stringify(rewritten))
}

// Published knowledge-base articles only.
//
// Ticket-derived text (resolution_notes/ai_draft) is written for the one
// person who raised the ticket and routinely contains specifics — names,
// account and order details, internal reasoning — and the model has no way
// to tell which parts were meant to stay internal.
//
// Promoting a resolved answer into the knowledge base is the human review
// step that generalises it and strips the specifics; that promotion is what
// makes content publicly answerable. Ticket-derived context belongs to the
// internal draft pipeline (lib/ingest/pipeline.ts), which is staff-facing.
async function runWidgetAgent(ctx: AgentFactoryContext) {
  const requestId = (ctx.input.forwardedProps as { requestId?: string } | undefined)?.requestId
  const run = takePendingRun(requestId)
  if (!run) {
    throw new Error('widget chat: run context expired or missing — retry the request')
  }
  const { org, widgetToken, turnId, model, query, visitorId, reservationId, test = false } = run

  // Checked alongside retrieval so the plan lookups add no waiting of their own.
  // Whether visitors can flag this workspace's answers is the same plan check the
  // panel page makes (app/widget/[widgetToken]/page.tsx); a lookup that fails
  // counts as no, so the answer itself is never held up by it.
  //
  // A widget that answers only from its knowledge base also looks up how to
  // reach the business, in parallel so it adds no wait, for the fallback reply
  // to a question its articles don't cover (lib/widget/contact-context.ts).
  // Best-effort like the main search: a failure means no contact details.
  const [retrieved, followUps, flagsAvailable, contactFound, sourceLinks] = await Promise.all([
    run.context ?? retrieveContext(run.lookupText ?? query, org.id),
    followUpsAvailable({ id: org.id, followUpsEnabled: org.widget_appearance?.followUpsEnabled !== false }),
    orgHasFeature(org.id, 'kb_review_queue').catch(() => false),
    needsContactLookup(org.widget_answer_scope, query)
      ? retrieveContext(CONTACT_LOOKUP_QUERY, org.id)
      : Promise.resolve(NO_CONTEXT),
    // Source links under the reply: the owner's switch and the plan, like
    // follow-ups. A lookup that fails counts as off.
    sourceLinksAvailable({ id: org.id, sourceLinksEnabled: org.widget_appearance?.sourceLinksEnabled === true }).catch(() => false),
  ])
  // Everything the model is given this turn: what was found up front plus
  // whatever its own searches add. Strong matches and near misses alike; usage
  // counts, answer sources, the support check and card grounding all read it.
  const turn = createTurnContext(retrieved)
  const contextBlock = turn.groundedText()
  // Shown to the model and allowed in the contact card, but not one of the
  // turn's articles: it answered nothing, so it must not count as the question
  // being covered or as a source of the answer.
  const contactBlock = widgetContactBlock(org.name, contactArticlesForTurn(retrieved, contactFound))

  // resourceId scopes memory to this org+visitor; threadId reuses the same
  // id since the widget has no "start a new conversation" affordance — a
  // visitor has exactly one ongoing thread today.
  const resourceId = `${test ? 'widget-test' : 'widget'}:${org.id}:${visitorId}`

  // Agent instantiated per-call — see lib/ai/agent.ts for why (model is
  // resolved per-org, so no single instance is valid across orgs). The
  // memory instance itself IS a shared singleton (lib/ai/memory.ts) — only
  // the Agent wrapper is rebuilt each call.
  const widgetAgent = new Agent({
    id: 'widget-chat-agent',
    name: 'widget-chat-agent',
    instructions: buildWidgetInstructions({
      orgName: org.name,
      answerScope: org.widget_answer_scope,
      guidance: org.widget_guidance,
      contextBlock,
      followUps,
      search: true,
      contactBlock,
    }),
    model: model as MastraModelConfig,
    memory: getWidgetChatMemory(),
    // Earlier turns' search results stay in the saved conversation but are not
    // sent to the model again, so a later message never pays to re-read them.
    inputProcessors: [new ToolCallFilter({ exclude: [SEARCH_TOOL_NAME] })],
    tools: {
      ...buildGenuiTools(
        () => turn.groundedText() + contactBlock,
        followUps ? { followUps: { ground: (labels) => groundFollowUps(org.id, labels) } } : {}
      ),
      [SEARCH_TOOL_NAME]: buildSearchTool({ turn, search: (q) => searchKnowledgeBase(q, org.id) }),
    },
  })

  // One id for this generation, so a repeated completion callback records the
  // answer once.
  const answerId = newAnswerId()

  // How long the request spent in validation, quota, model and retrieval
  // before the model was even called — the part of latency the visitor can't
  // see progress on.
  const streamStartedAt = performance.now()
  const result = await widgetAgent.stream(query, {
    memory: { thread: resourceId, resource: resourceId },
    modelSettings: { maxOutputTokens: 600 },
    maxSteps: MAX_AGENT_STEPS,
    // The stream failed after it started: record what was supplied with the
    // outcome failed. If onFinish already recorded this answer, this is a no-op.
    onError: async () => {
      if (test) return
      await recordAnswerSources({ orgId: org.id, answerId, surface: 'widget', outcome: 'failed', context: turn.articles() })
    },
    // Billed unconditionally once the stream completes — this endpoint has
    // no confidence-assessment step like the MCP/ticket pipelines do, so a
    // delivered answer is the bar for what counts as a deflection here.
    onFinish: async (event) => {
      // Written first and synchronously, before any of the awaited work below
      // — none of which this signal should depend on reaching, or be delayed
      // by. Read by app/api/widget/lead-signal/route.ts, which the client
      // polls right after this turn finishes to decide whether to show the
      // on-failure lead-capture prompt (see lib/widget/lead-capture.ts and
      // issue #11). An explicit ask for a human is the strongest signal
      // regardless of whether the KB happened to return something; a bare
      // greeting or acknowledgement ("hi", "thanks") finding no KB match
      // isn't really a failed answer, so it doesn't count as one either.
      //
      // Only recorded for workspaces that use the on-failure prompt: the other
      // modes never look it up, so there is nothing to hold.
      if (!test && org.widget_lead_capture_mode === 'on-failure') {
        setLeadSignal(
          widgetToken,
          visitorId,
          turnId,
          requestsHuman(query)
            ? 'human-requested'
            : // Near misses count as found: the model may well have answered from
              // them, and offering "we couldn't find anything" under an answer
              // reads as broken. Only an empty search is a failed answer here.
              turn.articles().length === 0 && !isGreetingOrAck(query)
              ? 'no-kb-match'
              : 'none',
          query
        )
      }
      // The recorded answer this turn produced, with the question and reply,
      // held for the same short window so the widget can ask for a signed
      // reference to it and let the visitor flag it (app/api/widget/lead-signal,
      // app/api/widget/flag). Written here, synchronously and before the awaited
      // work below, for the same reason as the signal above: the widget's lookup
      // arrives as soon as the stream closes. Only for a workspace whose plan
      // lets visitors flag, and nothing is kept past that window for an answer
      // nobody flags.
      if (!test && flagsAvailable) {
        setTurnAnswer(widgetToken, visitorId, turnId, {
          answerId,
          question: query,
          answer: typeof event?.text === 'string' ? event.text : '',
        })
      }

      await commitDeflection(org.id, reservationId).catch((e) => {
        logger.error('widget chat commitDeflection failed', { module: MOD, orgId: org.id, error: e })
      })
      if (test) return
      const supplied = turn.articles()
      await countArticleUsage(org.id, supplied)
      await recordAnswerSources({ orgId: org.id, answerId, surface: 'widget', outcome: 'generated', context: supplied })
      // Scheduled, never awaited: assesses how well the supplied articles
      // support this reply once the response has finished, and cannot change it.
      scheduleSourceSupport({
        orgId: org.id,
        answerId,
        surface: 'widget',
        question: query,
        answer: typeof event?.text === 'string' ? event.text : '',
        context: supplied,
      })
      // No article matched, so whatever was just said came from general
      // knowledge or from a near miss. Queue the question (never the visitor's
      // identity) for a person to review before anything like it is treated as
      // a KB answer; a near-miss answer is exactly the kind worth a closer look.
      //
      // After a follow-up search, the model's standalone question ("Team plan
      // price") is what a reviewer can act on; the visitor's own words ("and
      // for teams?") are kept beside it.
      if (!turn.matched()) {
        const reviewQuestion = turn.lastSearchQuery ?? query
        await captureUnansweredQuestion({
          orgId: org.id,
          source: 'widget',
          question: reviewQuestion,
          ...(turn.lastSearchQuery ? { visitorMessage: query } : {}),
          answer: typeof event?.text === 'string' ? event.text : '',
          embedding: await embedQueryCached(reviewQuestion, org.id).catch(() => undefined),
        })
      }
    },
  })

  // Mastra's fullStream is typed against Node's `stream/web` ReadableStream,
  // not the DOM lib global the factory's return type expects — same
  // structurally-identical-but-nominally-distinct type gap the old route had
  // at its createTextStreamResponse boundary. Cast at this one boundary.
  const onFirstText = () => {
    if (run.startedAt === undefined) return
    logger.info('widget chat timing', {
      module: MOD,
      orgId: org.id,
      prepMs: Math.round(streamStartedAt - run.startedAt),
      ttftMs: Math.round(performance.now() - run.startedAt),
    })
  }
  // Search calls stay on the server: their results are whole articles, which
  // the browser would otherwise keep and resend with every later message.
  const flat = flattenMastraStream(result.fullStream as unknown as AsyncIterable<unknown>, onFirstText, [SEARCH_TOOL_NAME])
  // With source links on, the pages this turn's articles came from are added
  // just before the reply finishes, once every search the model ran is in.
  return {
    fullStream: sourceLinks
      ? withSourceLinks(flat, () =>
          findSourceLinks(
            org.id,
            turn.articles().flatMap((a) => (a.articleId === undefined ? [] : [a.articleId]))
          )
        )
      : flat,
  }
}

const runtime = new CopilotRuntime({
  agents: {
    default: new BuiltInAgent({ type: 'aisdk', factory: runWidgetAgent }),
  },
})

const handler = createCopilotRuntimeHandler({
  runtime,
  mode: 'single-route',
  hooks: {
    onRequest: async (ctx) => {
      const result = await validateAndPrepare(ctx.request)
      if (result instanceof Response) throw result
      return result
    },
  },
})

export const POST = handler
