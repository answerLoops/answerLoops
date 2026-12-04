/**
 * Canary questions (#712): the rules that judge one canary against the
 * articles retrieval returned for it, and the limits on what an owner can
 * write. Pure, with no database or model calls, so every rule is tested
 * directly (tests/unit/kb-canary.test.ts). The runner that embeds, retrieves
 * and stores results is lib/kb/canary-runner.ts.
 */

/** Most canary questions one workspace can keep. */
export const MAX_CANARIES_PER_ORG = 25
export const MAX_CANARY_QUESTION_CHARS = 300
export const MAX_CANARY_PHRASES = 10
export const MAX_CANARY_PHRASE_CHARS = 200
export const MAX_CANARY_NOTE_CHARS = 500

/** One retrieved article, as the assistant would see it. */
export interface CanaryMaterial {
  articleId: number
  /** The article's title and body, the same text the answer path is given. */
  text: string
}

export interface CanaryJudgement {
  outcome: 'pass' | 'fail'
  /** Must-include phrases that no retrieved article contains. */
  missing: string[]
  /** Must-not-include phrases still present, with the first article holding each. */
  stale: { phrase: string; articleId: number }[]
}

/**
 * Lower-case, compatibility-normalised text with punctuation and symbols
 * turned into spaces and runs of whitespace collapsed. "14-day refunds!" and
 * "14 day   Refunds" read the same.
 */
export function normalizeForMatch(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\p{P}\p{S}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Whether `phrase` appears in `text` as whole words after normalising both, so
 * "14 days" matches "within 14 days." but not "114 days".
 */
export function containsPhrase(text: string, phrase: string): boolean {
  const needle = normalizeForMatch(phrase)
  if (!needle) return false
  return ` ${normalizeForMatch(text)} `.includes(` ${needle} `)
}

/**
 * Pass only when every must-include phrase appears in at least one retrieved
 * article and no must-not-include phrase appears in any of them.
 */
export function judgeCanary(
  material: CanaryMaterial[],
  mustInclude: string[],
  mustNotInclude: string[]
): CanaryJudgement {
  // Each phrase has to sit inside one article: joining them first would let
  // the end of one and the start of the next make a phrase neither holds.
  const missing = mustInclude.filter((phrase) => !material.some((m) => containsPhrase(m.text, phrase)))
  const stale: CanaryJudgement['stale'] = []
  for (const phrase of mustNotInclude) {
    const holder = material.find((m) => containsPhrase(m.text, phrase))
    if (holder) stale.push({ phrase, articleId: holder.articleId })
  }
  return { outcome: missing.length === 0 && stale.length === 0 ? 'pass' : 'fail', missing, stale }
}

export interface CanaryInput {
  question: string
  mustInclude: string[]
  mustNotInclude: string[]
  note: string | null
}

/**
 * Cleans and checks what an owner typed. Trims every field, drops blank and
 * repeated phrases (repeats judged after normalising), and returns the first
 * problem in plain words, or the cleaned canary.
 */
export function validateCanaryInput(raw: {
  question?: unknown
  mustInclude?: unknown
  mustNotInclude?: unknown
  note?: unknown
}): { ok: true; value: CanaryInput } | { ok: false; error: string } {
  const question = typeof raw.question === 'string' ? raw.question.replace(/\s+/g, ' ').trim() : ''
  if (!question) return { ok: false, error: 'Type the question the way a customer would ask it.' }
  if (question.length > MAX_CANARY_QUESTION_CHARS) {
    return { ok: false, error: `Keep the question to ${MAX_CANARY_QUESTION_CHARS} characters or fewer.` }
  }

  const phrases = (value: unknown, label: string): string[] | string => {
    if (value === undefined || value === null) return []
    if (!Array.isArray(value) || value.some((p) => typeof p !== 'string')) return `${label} must be a list of phrases.`
    const seen = new Set<string>()
    const out: string[] = []
    for (const p of value as string[]) {
      const cleaned = p.replace(/\s+/g, ' ').trim()
      const key = normalizeForMatch(cleaned)
      if (!key || seen.has(key)) continue
      if (cleaned.length > MAX_CANARY_PHRASE_CHARS) return `Keep each phrase to ${MAX_CANARY_PHRASE_CHARS} characters or fewer.`
      seen.add(key)
      out.push(cleaned)
    }
    if (out.length > MAX_CANARY_PHRASES) return `Use ${MAX_CANARY_PHRASES} phrases or fewer in each list.`
    return out
  }

  const mustInclude = phrases(raw.mustInclude, 'Must include')
  if (typeof mustInclude === 'string') return { ok: false, error: mustInclude }
  if (mustInclude.length === 0) return { ok: false, error: 'Add at least one phrase the answer must include.' }
  const mustNotInclude = phrases(raw.mustNotInclude, 'Must not include')
  if (typeof mustNotInclude === 'string') return { ok: false, error: mustNotInclude }

  const includeKeys = new Set(mustInclude.map(normalizeForMatch))
  const clash = mustNotInclude.find((p) => includeKeys.has(normalizeForMatch(p)))
  if (clash) return { ok: false, error: `"${clash}" can't be both required and ruled out.` }

  const noteRaw = typeof raw.note === 'string' ? raw.note.trim() : ''
  if (noteRaw.length > MAX_CANARY_NOTE_CHARS) {
    return { ok: false, error: `Keep the note to ${MAX_CANARY_NOTE_CHARS} characters or fewer.` }
  }

  return { ok: true, value: { question, mustInclude, mustNotInclude, note: noteRaw || null } }
}

export interface CanaryRunSummary {
  runId: number | null
  status: 'completed' | 'skipped' | 'failed'
  total: number
  passed: number
  failed: number
  errored: number
  /** Why the run was skipped or did not finish, written for the owner. */
  reason: string | null
}

/** The one line a sync notice adds about canaries, or null when there are none. */
export function canarySummaryLine(summary: CanaryRunSummary | null): string | null {
  if (!summary || summary.total === 0) return null
  if (summary.status === 'skipped') return `Canary questions were not checked: ${summary.reason ?? 'the run was skipped'}`
  if (summary.status === 'failed') return 'Canary questions could not be checked this time.'
  const notPassing = summary.failed + summary.errored
  if (notPassing === 0) {
    return `${summary.passed} of ${summary.total} canary question${summary.total === 1 ? ' passes' : 's pass'}`
  }
  return `${notPassing} of ${summary.total} canary question${summary.total === 1 ? '' : 's'} ${notPassing === 1 ? 'fails' : 'fail'}. See Knowledge Base → Canary questions`
}

// One definition, on the table that stores it (type-only, so nothing is loaded).
export type { CanaryDriftState } from '@/lib/db/schema'
import type { CanaryDriftState } from '@/lib/db/schema'

// What an import puts between the page or file name and a section heading
// ("Pricing › Pro"; see chunkMarkdown and lib/ingest/url.ts).
const IMPORTED_TITLE_SEPARATOR = ' › '

/**
 * The question "Pin as canary" fills in for an article. An imported section's
 * title carries its page or file in front ("refund-policy › How long do refunds
 * take?"), which a customer would never type, so only the heading is kept. A
 * title without that part is used as it is.
 */
export function pinnableQuestion(title: string): string {
  const at = title.lastIndexOf(IMPORTED_TITLE_SEPARATOR)
  const heading = at === -1 ? title : title.slice(at + IMPORTED_TITLE_SEPARATOR.length)
  return heading.trim() || title.trim()
}

/**
 * How one judged result moves a canary's alert state, and whether it raises a
 * drift alert. Only a failure after a pass is drift, so a canary that has never
 * passed stays quiet. Only a check that followed a change to the knowledge base
 * (a sync or an embedding change) raises the alert: a person who clicked Check
 * now is already looking, and the canary stays armed so the next automatic
 * check still reports it. One alert per drift: once alerted, later failures say
 * nothing until the canary passes again. A result that could not be checked
 * changes nothing.
 */
export function nextDriftState(
  state: CanaryDriftState,
  outcome: 'pass' | 'fail' | 'error',
  automatic: boolean
): { state: CanaryDriftState; alert: boolean } {
  if (outcome === 'pass') return { state: 'passing', alert: false }
  if (outcome === 'fail' && state === 'passing' && automatic) return { state: 'alerted', alert: true }
  return { state, alert: false }
}
