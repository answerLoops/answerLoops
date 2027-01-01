/**
 * Whether a workspace can already answer from its knowledge base, as setup
 * shows it. Plain data and one pure decision, shared by the query
 * (lib/db/queries/kb-readiness.ts) and the onboarding wizard.
 */

export type KnowledgeReadiness =
  /** At least one article an answer can use. Imports may still be running. */
  | { state: 'ready' }
  /** Nothing to answer from yet, and an import or sync is queued or running. */
  | { state: 'importing'; source: string | null; progress: number; total: number }
  /** Nothing to answer from, and the latest run of a source failed. `detail` is written for the workspace owner. */
  | { state: 'failed'; source: string | null; detail: string | null }
  /** Something was added or a sync finished, but no answer can use it: unpublished, superseded, not embedded, or no content found. */
  | { state: 'not_usable' }
  | { state: 'empty' }

/** The latest run of one connected source. */
export interface SourceRun {
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled'
  detail: string | null
  progress: number
  total: number
  source: string | null
}

export function decideReadiness(input: { answerable: boolean; hasArticles: boolean; runs: SourceRun[] }): KnowledgeReadiness {
  if (input.answerable) return { state: 'ready' }

  // A running import says more than one still waiting its turn.
  const active = input.runs.find((r) => r.status === 'running') ?? input.runs.find((r) => r.status === 'queued')
  if (active) return { state: 'importing', source: active.source, progress: active.progress, total: active.total }

  const failed = input.runs.find((r) => r.status === 'failed')
  if (failed) return { state: 'failed', source: failed.source, detail: failed.detail }

  if (input.hasArticles || input.runs.some((r) => r.status === 'succeeded')) return { state: 'not_usable' }
  return { state: 'empty' }
}

const STATES: readonly string[] = ['ready', 'importing', 'failed', 'not_usable', 'empty'] satisfies KnowledgeReadiness['state'][]

/** Reads the route's reply; anything else (an error body, a proxy page) is null. */
export function parseReadiness(body: unknown): KnowledgeReadiness | null {
  const state = (body as { state?: unknown } | null)?.state
  return typeof state === 'string' && STATES.includes(state) ? (body as KnowledgeReadiness) : null
}
