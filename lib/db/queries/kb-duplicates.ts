import { and, eq, or, sql } from 'drizzle-orm'
import { getDb } from '../drizzle'
import { kbArticles } from '../schema'
import { isExactDuplicate } from '@/lib/kb/duplicates'
import { normalizeForHash } from '@/lib/kb/revision'
import { escapeLike } from '@/lib/db/like'

// Either a database or an open transaction; both can run these queries.
type Executor = Pick<ReturnType<typeof getDb>, 'select' | 'execute'>

/** Thrown when an article cannot be added because an exact copy is already in the workspace. */
export class DuplicateArticleError extends Error {
  readonly existingId: number
  constructor(existingId: number) {
    super('This is already in the knowledge base')
    this.name = 'DuplicateArticleError'
    this.existingId = existingId
  }
}

/**
 * The id of an article in this workspace whose question and answer are exactly
 * the given text (see isExactDuplicate), or null.
 *
 * The database narrows the candidates to articles whose question and answer
 * match after the same whitespace collapsing the fingerprint uses (the answer
 * through an index, so the cost does not grow with the workspace), then the
 * fingerprint itself decides, so a match is always a true exact duplicate. The narrowing
 * can only miss, never wrongly match: text with unusual whitespace that the
 * database treats differently from the fingerprint is simply not found here,
 * and retrieval still never supplies the same text twice.
 *
 * An imported section passes `sectionHeading`, the heading its title was built
 * from. Imported titles carry the page or file in front ("Pricing › Pro", see
 * chunkMarkdown), so the same section uploaded under another file name, or
 * repeated across the pages of a site crawl, would otherwise never count as a
 * copy. For a section, a copy is the same heading over the same body, whatever
 * page title is in front of it, including an article imported before titles
 * carried the page at all (a bare "Pro").
 */
export async function findExactDuplicate(
  executor: Executor,
  orgId: number,
  question: string,
  answer: string,
  opts?: { sectionHeading?: string }
): Promise<number | null> {
  // The doubled backslash reaches Postgres as the single-backslash regex escape for whitespace.
  const storedQuestion = sql`btrim(regexp_replace(${kbArticles.question}, '\\s+', ' ', 'g'))`
  // Matches the expression of idx_kb_articles_org_answer_hash (migration 0111), so the answer narrows through the index.
  const answerHash = sql`md5(btrim(regexp_replace(${kbArticles.answer}, '\\s+', ' ', 'g'))) = md5(btrim(regexp_replace(${answer}, '\\s+', ' ', 'g')))`
  const full = normalizeForHash(question)
  const heading = opts?.sectionHeading === undefined ? '' : normalizeForHash(opts.sectionHeading)
  const asSection = heading !== '' && heading !== full

  const candidates = await executor
    .select({ id: kbArticles.id, question: kbArticles.question, answer: kbArticles.answer })
    .from(kbArticles)
    .where(
      and(
        eq(kbArticles.orgId, orgId),
        answerHash,
        asSection
          ? or(
              sql`${storedQuestion} = ${full}`,
              sql`${storedQuestion} = ${heading}`,
              sql`${storedQuestion} LIKE ${`%${SECTION_SEPARATOR}${escapeLike(heading)}`}`
            )
          : sql`${storedQuestion} = ${full}`
      )
    )
  const match = candidates.find((c) =>
    asSection
      ? isExactDuplicate({ question: '', answer: c.answer }, { question: '', answer }) && isSameSection(c.question, full, heading)
      : isExactDuplicate(c, { question, answer })
  )
  return match?.id ?? null
}

// What chunkMarkdown puts between a page title and a section heading.
const SECTION_SEPARATOR = ' › '

// The database narrowing is a LIKE, which also matches a heading that merely
// ends the same way ("Not getting started" for "getting started"); this keeps
// only the same title, the bare heading, or the heading after a page title.
function isSameSection(storedQuestion: string, full: string, heading: string): boolean {
  const stored = normalizeForHash(storedQuestion)
  return stored === full || stored === heading || stored.endsWith(`${SECTION_SEPARATOR}${heading}`)
}

// Most values sent in one query, so a large import never builds an oversized statement.
const BATCH_SIZE = 1000

// Same normalisation as the single lookup and idx_kb_articles_org_answer_hash (migration 0111).
const normalizedSql = (column: ReturnType<typeof sql>) => sql`md5(btrim(regexp_replace(${column}, '\\s+', ' ', 'g')))`

function textArray(values: string[]) {
  return sql`ARRAY[${sql.join(values.map((v) => sql`${v}`), sql`, `)}]::text[]`
}

function chunks<T>(items: readonly T[]): T[][] {
  const out: T[][] = []
  for (let i = 0; i < items.length; i += BATCH_SIZE) out.push(items.slice(i, i + BATCH_SIZE))
  return out
}

/**
 * findExactDuplicate for many items at once: one query per 1,000 items instead
 * of one per item. Results line up with the input, each the id of an existing
 * article in this workspace or null, decided by the same rule as the single
 * lookup. The database narrows by answer (through the indexed hash) and by
 * question, the same way findExactDuplicate does, so an answer shared by many
 * articles under other questions does not come back; the fingerprint comparison
 * then decides, so a match is always a true exact duplicate. When several
 * articles match one item, the lowest id wins.
 */
export async function findExactDuplicates(
  executor: Executor,
  orgId: number,
  items: { question: string; answer: string; sectionHeading?: string }[]
): Promise<(number | null)[]> {
  const results: (number | null)[] = []
  // The doubled backslash reaches Postgres as the single-backslash regex escape for whitespace.
  const storedQuestion = sql`btrim(regexp_replace(a.question, '\\s+', ' ', 'g'))`
  for (const batch of chunks(items)) {
    const keys = batch.map((item) => {
      const full = normalizeForHash(item.question)
      const heading = item.sectionHeading === undefined ? '' : normalizeForHash(item.sectionHeading)
      const asSection = heading !== '' && heading !== full
      return {
        full,
        heading: asSection ? heading : '',
        headingLike: asSection ? `%${SECTION_SEPARATOR}${escapeLike(heading)}` : '',
      }
    })
    const rows = (await executor.execute(sql`
      SELECT v.ord AS ord, a.id AS id, a.question AS question, a.answer AS answer
      FROM unnest(
        ${textArray(batch.map((i) => i.answer))},
        ${textArray(keys.map((k) => k.full))},
        ${textArray(keys.map((k) => k.heading))},
        ${textArray(keys.map((k) => k.headingLike))}
      ) WITH ORDINALITY AS v(answer, full_q, heading, heading_like, ord)
      JOIN kb_articles a
        ON a.org_id = ${orgId}
       AND ${normalizedSql(sql`a.answer`)} = ${normalizedSql(sql`v.answer`)}
       AND (
         ${storedQuestion} = v.full_q
         OR (v.heading <> '' AND (${storedQuestion} = v.heading OR ${storedQuestion} LIKE v.heading_like))
       )
      ORDER BY v.ord, a.id
    `)) as unknown as { ord: string | number; id: number; question: string; answer: string }[]

    const candidates = new Map<number, { id: number; question: string; answer: string }[]>()
    for (const row of rows) {
      const ord = Number(row.ord) - 1
      const list = candidates.get(ord) ?? []
      list.push({ id: Number(row.id), question: row.question, answer: row.answer })
      candidates.set(ord, list)
    }

    batch.forEach((item, index) => {
      const full = normalizeForHash(item.question)
      const heading = item.sectionHeading === undefined ? '' : normalizeForHash(item.sectionHeading)
      const asSection = heading !== '' && heading !== full
      const match = (candidates.get(index) ?? []).find((c) =>
        asSection
          ? isExactDuplicate({ question: '', answer: c.answer }, { question: '', answer: item.answer }) && isSameSection(c.question, full, heading)
          : isExactDuplicate(c, item)
      )
      results.push(match?.id ?? null)
    })
  }
  return results
}

/**
 * How many articles in this workspace already hold each of the given answers
 * (compared after the same whitespace collapsing, through the indexed hash).
 * Counts line up with the input; an answer nobody holds counts 0.
 */
export async function countAnswerHashInOrg(executor: Executor, orgId: number, answers: string[]): Promise<number[]> {
  const counts: number[] = []
  for (const batch of chunks(answers)) {
    const rows = (await executor.execute(sql`
      SELECT v.ord AS ord, count(a.id)::int AS n
      FROM unnest(${textArray(batch)}) WITH ORDINALITY AS v(answer, ord)
      LEFT JOIN kb_articles a
        ON a.org_id = ${orgId}
       AND ${normalizedSql(sql`a.answer`)} = ${normalizedSql(sql`v.answer`)}
      GROUP BY v.ord
    `)) as unknown as { ord: string | number; n: number }[]
    const byOrd = new Map(rows.map((r) => [Number(r.ord) - 1, Number(r.n)]))
    batch.forEach((_a, index) => counts.push(byOrd.get(index) ?? 0))
  }
  return counts
}
