import { triageMessage } from '@/lib/ai/triage'
import { NoAIProviderConfiguredError } from '@/lib/ai/models'
import { logger } from '@/lib/logger'
import type { TicketCategory } from '@/types'

const MOD = 'ai/answerable'

/**
 * Categories the knowledge base cannot answer. A bug report describes something
 * broken and a feature request asks for something that does not exist yet, so
 * a documentation-grounded "answer" would either invent a resolution or explain
 * away a real problem. The ticket pipeline already skips drafting for these
 * (lib/ai/agent.ts); the instant-answer paths use the same rule.
 */
export type NotAnswerableCategory = Extract<TicketCategory, 'bug' | 'feature_request'>

export function isNotKBAnswerable(category: TicketCategory | null): category is NotAnswerableCategory {
  return category === 'bug' || category === 'feature_request'
}

/**
 * Classifies a question with the same triage step tickets get. Never rejects:
 * when classification fails the question is answered as before, the same way
 * the ticket pipeline carries on with its placeholder triage. Returns null then.
 */
export async function classifyQuestion(question: string, orgId: number): Promise<TicketCategory | null> {
  try {
    return (await triageMessage(question, orgId)).category
  } catch (err) {
    // A missing provider is expected and surfaces on the answer step itself.
    if (!(err instanceof NoAIProviderConfiguredError)) {
      logger.error('question classification failed — answering without it', { module: MOD, orgId, error: err })
    }
    return null
  }
}

/** Where the reply is shown, so it can point the asker to the right next step. */
export type NotAnswerableSurface = 'agent_api' | 'discord'

/**
 * The reply given instead of a generated answer. It says plainly why there is
 * no answer and what to do next, without claiming anything about the product.
 */
export function notAnswerableReply(category: NotAnswerableCategory, surface: NotAnswerableSurface): string {
  const kind = category === 'bug' ? 'a bug report' : 'a feature request'
  const why =
    category === 'bug'
      ? 'a fix may not exist yet, so it needs someone on the team to look at it'
      : "it asks for something the product may not do yet, so it needs someone on the team to consider it"
  const next =
    surface === 'discord'
      ? 'Please share the details with the team so they can follow up.'
      : 'Please open a ticket with the details so the team can follow up.'
  return `This sounds like ${kind} rather than a question the documentation can answer: ${why}. ${next}`
}
