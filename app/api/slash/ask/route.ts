import { z } from 'zod'
import { Agent } from '@mastra/core/agent'
import type { MastraModelConfig } from '@mastra/core/llm'
import { searchArticles } from '@/lib/db/queries/kb'
import { embedText } from '@/lib/ai/embed'
import { chatModel, DEFAULT_CHAT_MODEL, NoAIProviderConfiguredError } from '@/lib/ai/models'
import { aiUnavailableMessage } from '@/lib/ai/errors'
import { reserveGeneration, commitDeflection } from '@/lib/billing/usage'
import { orgRateLimitPerMinute } from '@/lib/billing/entitlements-server'
import { rateLimitShared } from '@/lib/ratelimit'
import { orgForBotCredential, guildBelongsToOrg } from '@/app/api/slash/slash-auth'
import { logger } from '@/lib/logger'
import { countArticleUsage, newAnswerId, recordAnswerSources } from '@/lib/kb/usage'
import { referenceMessage } from '@/lib/ai/reference-block'
import { scheduleSourceSupport, type SupportContextEntry } from '@/lib/kb/support/runner'
import { classifyQuestion, isNotKBAnswerable, notAnswerableReply } from '@/lib/ai/answerable'
import { deferAfterResponse } from '@/lib/after-response'
import { captureUnansweredQuestion } from '@/lib/kb/review-capture'

const MOD = 'api/slash/ask'
const RATE_LIMIT_WINDOW_MS = 60_000

const Schema = z.object({
  question: z.string().min(5).max(1000),
  channel_id: z.string(),
  guild_id: z.string().regex(/^\d{1,25}$/),
})

export async function POST(request: Request) {
  const orgId = await orgForBotCredential(request)
  if (orgId === null) return new Response('Unauthorized', { status: 401 })

  let body: unknown
  try { body = await request.json() } catch { return Response.json({ error: 'Invalid JSON' }, { status: 400 }) }

  const parsed = Schema.safeParse(body)
  if (!parsed.success) return Response.json({ error: parsed.error.flatten() }, { status: 400 })

  // The command runs for the org that owns the server it was used in, never
  // for whichever org the credential happens to name.
  if (!(await guildBelongsToOrg(parsed.data.guild_id, orgId))) {
    return Response.json({ error: 'This Discord server is not connected to this account' }, { status: 403 })
  }

  const orgRateLimitMax = await orgRateLimitPerMinute(orgId)
  const rateLimit = await rateLimitShared(`slash-ask:${orgId}`, orgRateLimitMax, RATE_LIMIT_WINDOW_MS)
  if (!rateLimit.ok) {
    return Response.json({ error: 'Rate limit exceeded' }, { status: 429 })
  }

  const { question } = parsed.data

  // Reserved before any model work starts — same atomic quota path as
  // generate_answer (MCP/Agent API), which this endpoint had never gone
  // through, letting it run unmetered against the org's deflection allowance.
  const reservation = await reserveGeneration(orgId)
  if (!reservation.granted) {
    return Response.json({ error: 'Monthly usage limit reached — upgrade the plan or wait for the next billing cycle.' }, { status: 402 })
  }

  // One id for this generation, so a repeat records the answer once.
  const answerId = newAnswerId()

  // Classified alongside the knowledge-base search, so it adds no wait of its
  // own. Never rejects (lib/ai/answerable.ts).
  const classified = classifyQuestion(question, orgId)

  // Embed question → KB semantic search for context
  let kbMessages: ReturnType<typeof referenceMessage>[] = []
  let kbArticleIds: { articleId: number }[] = []
  // The same articles with their text, held only in memory for the source-support check.
  let kbSupplied: SupportContextEntry[] = []
  // Set only when the search itself ran, so a failed embedding or search is
  // never mistaken for a question the knowledge base has no article for.
  let searchVector: number[] | undefined
  try {
    const vector = await embedText(question, orgId)
    const kbResults = await searchArticles(vector, 3, orgId)
    searchVector = vector
    kbArticleIds = kbResults.map((a) => ({ articleId: a.id }))
    kbSupplied = kbResults.map((a) => ({ articleId: a.id, summary: a.question, answer: a.answer }))
    if (kbResults.length) {
      // Stored text goes in a user message ahead of the question, never in the
      // agent's instructions, so it is read as material to answer from.
      kbMessages = [referenceMessage(
        'These knowledge base articles may help answer the question that follows.',
        kbResults.map((a) => ({ question: a.question, answer: a.answer }))
      )]
    }
  } catch {
    // KB context is best-effort — answer without it if embedding fails
  }

  // Bug reports and feature requests are not answered from the knowledge base,
  // matching the ticket pipeline: the fix or feature may not exist yet, so a
  // confident answer would mislead. Nothing is generated, so nothing is billed
  // as an AI reply and no answer is recorded.
  const category = await classified
  if (isNotKBAnswerable(category)) {
    logger.info('slash /ask declined a bug report or feature request', { module: MOD, orgId, category })
    return Response.json({ answer: notAnswerableReply(category, 'discord') })
  }

  try {
    // Agent instantiated per-call — see lib/ai/agent.ts for why (model is
    // resolved per-org, so no single instance is valid across orgs).
    const askAgent = new Agent({
      id: 'slash-ask-agent',
      name: 'slash-ask-agent',
      instructions: `You are a helpful support assistant for a Discord community.
Answer concisely in markdown. Respond in the same language as the question.
If you cite a KB article, reference the question it answered. If you don't know, say so honestly.`,
      model: (await chatModel(DEFAULT_CHAT_MODEL, orgId)) as MastraModelConfig,
    })
    const { text } = await askAgent.generate([...kbMessages, { role: 'user' as const, content: question }])

    // Billed unconditionally on a successful answer — this endpoint has no
    // confidence-assessment step like the MCP/ticket pipelines do, so a
    // delivered answer is the bar for what counts as a deflection here.
    await commitDeflection(orgId, reservation.generationId).catch((e) => {
      logger.error('slash /ask commitDeflection failed', { module: MOD, orgId, error: e })
    })

    await countArticleUsage(orgId, kbArticleIds)
    await recordAnswerSources({ orgId, answerId, surface: 'discord', outcome: 'generated', context: kbArticleIds })
    // Scheduled, never awaited: runs once the response has finished and cannot change it.
    scheduleSourceSupport({ orgId, answerId, surface: 'discord', question, answer: text, context: kbSupplied })

    // The search ran and found no article, so this answer came from general
    // knowledge. Queue the question (never who asked it) for a person to turn
    // into an article. Deferred until the response has gone out, so it cannot
    // delay the answer in Discord.
    if (searchVector && kbArticleIds.length === 0) {
      const embedding = searchVector
      deferAfterResponse(() =>
        captureUnansweredQuestion({ orgId, source: 'discord', question, answer: text, embedding })
      )
    }

    logger.info('slash /ask answered', { module: MOD, orgId })
    return Response.json({ answer: text })
  } catch (err) {
    if (err instanceof NoAIProviderConfiguredError) {
      return Response.json({ error: aiUnavailableMessage(err, 'No AI provider configured for this org — an admin needs to connect one in Settings → AI Model.') }, { status: 503 })
    }
    await recordAnswerSources({ orgId, answerId, surface: 'discord', outcome: 'failed', context: kbArticleIds })
    logger.error('slash /ask AI failed', { module: MOD, error: err })
    return Response.json({ error: 'AI failed to generate an answer' }, { status: 500 })
  }
}
