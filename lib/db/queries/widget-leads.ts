import { and, desc, eq, sql } from 'drizzle-orm'
import { getDb } from '../drizzle'
import { widgetLeads } from '../schema'

interface WidgetLead {
  id: number
  orgId: number
  widgetToken: string
  email: string
  question: string | null
  createdAt: string
}

function toLead(row: typeof widgetLeads.$inferSelect): WidgetLead {
  return {
    id: row.id,
    orgId: row.orgId,
    widgetToken: row.widgetToken,
    email: row.email,
    question: row.question,
    createdAt: row.createdAt,
  }
}

/**
 * @param question The question the visitor couldn't get answered, when this
 *   lead came from the on-failure prompt. Omit (or pass undefined) for an
 *   up-front-gate lead, collected before any question exists.
 *
 * A repeat submission from the same org+email never creates a second row, but
 * it does fill in a question the existing row doesn't have yet — so a visitor
 * who left their email at the up-front gate and later submits it again through
 * the on-failure prompt still gets their question recorded. An existing
 * question is never overwritten.
 */
export async function saveWidgetLead(
  orgId: number,
  widgetToken: string,
  email: string,
  question?: string
): Promise<{ isNew: boolean }> {
  // xmax is 0 on a row this statement just inserted and non-zero on one the
  // conflict clause updated, which is how a first submission is told apart from
  // a repeat without a second query.
  const rows = await getDb()
    .insert(widgetLeads)
    .values({ orgId, widgetToken, email, question: question ?? null })
    .onConflictDoUpdate({
      target: [widgetLeads.orgId, widgetLeads.email],
      set: { question: sql`coalesce(${widgetLeads.question}, excluded.question)` },
    })
    .returning({ inserted: sql<boolean>`(xmax = 0)` })
  return { isNew: rows[0]?.inserted === true }
}

/** The id of the lead saved for this workspace and (already normalised) address, or null. */
export async function getWidgetLeadId(orgId: number, email: string): Promise<number | null> {
  const [row] = await getDb()
    .select({ id: widgetLeads.id })
    .from(widgetLeads)
    .where(and(eq(widgetLeads.orgId, orgId), eq(widgetLeads.email, email)))
    .limit(1)
  return row?.id ?? null
}

export async function listWidgetLeads(orgId: number): Promise<WidgetLead[]> {
  const rows = await getDb()
    .select()
    .from(widgetLeads)
    .where(eq(widgetLeads.orgId, orgId))
    .orderBy(desc(widgetLeads.createdAt))
  return rows.map(toLead)
}
