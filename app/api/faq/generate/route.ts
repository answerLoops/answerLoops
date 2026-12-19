import { requireOrgAccess } from '@/lib/auth/org'
import { getResolvedTicketsThisWeek, saveFAQDraft } from '@/lib/db/queries/faq'
import { FAQ_MANAGER_ROLES, faqAccessStatus } from '@/lib/faq/access'
import { generateFAQ } from '@/lib/ai/faq-generator'
import { NoAIProviderConfiguredError } from '@/lib/ai/models'
import { aiUnavailableMessage } from '@/lib/ai/errors'
import { logger } from '@/lib/logger'
import { getRequestId } from '@/lib/request-id'

const MOD = 'api/faq/generate'

/**
 * Generates a FAQ from the week's resolved tickets and saves it as the
 * workspace's draft, replacing any draft already waiting. Nothing is served
 * until an owner or admin publishes it (app/api/faq/drafts/[id]/publish).
 * Owners and admins only.
 */
export async function POST(req: Request) {
  const access = await requireOrgAccess(FAQ_MANAGER_ROLES)
  if (!access.ok) return Response.json({ error: access.error }, { status: faqAccessStatus(access.error) })
  const orgId = access.orgId

  try {
    const tickets = await getResolvedTicketsThisWeek(orgId)

    const now = new Date()
    const weekStart = new Date(now)
    weekStart.setDate(now.getDate() - now.getDay() + 1) // Monday
    weekStart.setHours(0, 0, 0, 0)

    const weekEnd = new Date(weekStart)
    weekEnd.setDate(weekStart.getDate() + 6) // Sunday

    let content: string
    try {
      content = await generateFAQ(tickets, orgId)
    } catch (err) {
      if (err instanceof NoAIProviderConfiguredError) {
        return Response.json({ error: aiUnavailableMessage(err, 'No AI provider configured — connect one in Settings → AI Model to generate an FAQ.') }, { status: 503 })
      }
      throw err
    }
    const draft = await saveFAQDraft(
      weekStart.toISOString().split('T')[0],
      weekEnd.toISOString().split('T')[0],
      content,
      tickets.length,
      orgId
    )

    return Response.json({ ok: true, draft_id: draft.id, ticket_count: tickets.length })
  } catch (err) {
    logger.error('faq generation failed', { module: MOD, requestId: getRequestId(req), orgId, error: err })
    return Response.json({ error: 'Internal server error' }, { status: 500 })
  }
}
