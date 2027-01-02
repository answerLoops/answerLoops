import { eq } from 'drizzle-orm'
import { getDb } from '../drizzle'
import { aiAssessments, type AssessmentHeldReason } from '../schema'
import type { AIAssessment } from '@/types'

type Writer = Pick<ReturnType<typeof getDb>, 'insert'>

function toAssessment(row: typeof aiAssessments.$inferSelect): AIAssessment {
  return {
    ticket_id: row.ticketId,
    confidence: row.confidence,
    answered_fully: row.answeredFully as 0 | 1,
    auto_deflected: row.autoDeflected as 0 | 1,
    reasoning: row.reasoning,
    model: row.model,
    held_reason: row.heldReason ?? null,
    created_at: row.createdAt,
  }
}

export async function saveAssessment(
  input: {
    ticketId: number
    confidence: number
    answeredFully: boolean
    autoDeflected: boolean
    reasoning: string
    model: string
    /** Why a confident answer was held although the channel's switch was on; omit or null otherwise. */
    heldReason?: AssessmentHeldReason | null
  },
  db: Writer = getDb()
): Promise<void> {
  await db
    .insert(aiAssessments)
    .values({
      ticketId: input.ticketId,
      confidence: input.confidence,
      answeredFully: input.answeredFully ? 1 : 0,
      autoDeflected: input.autoDeflected ? 1 : 0,
      reasoning: input.reasoning,
      model: input.model,
      heldReason: input.heldReason ?? null,
    })
    .onConflictDoUpdate({
      target: aiAssessments.ticketId,
      set: {
        confidence: input.confidence,
        answeredFully: input.answeredFully ? 1 : 0,
        autoDeflected: input.autoDeflected ? 1 : 0,
        reasoning: input.reasoning,
        model: input.model,
        heldReason: input.heldReason ?? null,
      },
    })
}

/**
 * Records that the automatic answer was sent but isn't up: the channel never
 * confirmed it, or holds it for a moderator. Kept with the assessment rather than read from the draft, so it still
 * holds after somebody approves or dismisses the draft.
 */
export async function markSendUnconfirmed(ticketId: number, reason: 'send_unconfirmed' | 'send_queued' = 'send_unconfirmed'): Promise<void> {
  await getDb().update(aiAssessments).set({ heldReason: reason }).where(eq(aiAssessments.ticketId, ticketId))
}

export async function getAssessment(ticketId: number): Promise<AIAssessment | null> {
  const [row] = await getDb()
    .select()
    .from(aiAssessments)
    .where(eq(aiAssessments.ticketId, ticketId))
    .limit(1)
  return row ? toAssessment(row) : null
}
