import { and, desc, eq, inArray, lt, sql } from 'drizzle-orm'
import { getDb } from '../drizzle'
import { kbArticles, kbCanaryQuestions, kbCanaryResults, kbCanaryRuns, orgs, type CanaryStaleHit } from '../schema'
import { MAX_CANARIES_PER_ORG, nextDriftState, type CanaryDriftState, type CanaryInput } from '@/lib/kb/canary'

// Serialises canary creation per workspace so two requests can't both pass the cap.
const CANARY_CAP_LOCK_CLASS = 8461

/** A run still 'running' after this long is treated as abandoned (the worker died). */
export const CANARY_RUN_STALE_MS = 15 * 60_000

/** How many past runs a workspace keeps; older ones and their results are removed. */
export const CANARY_RUNS_KEPT = 20

export type CanaryTrigger = 'sync' | 'embedding_change' | 'manual'
export type CanaryOutcome = 'pass' | 'fail' | 'error'

export interface CanaryRow {
  id: number
  question: string
  mustInclude: string[]
  mustNotInclude: string[]
  note: string | null
  createdAt: string
  updatedAt: string
  driftState: CanaryDriftState
}

export interface CanaryLastResult {
  runId: number
  outcome: CanaryOutcome
  missing: string[]
  stale: CanaryStaleHit[]
  articleIds: number[]
  checkedAt: string
  /** True when the canary was edited after this result, so it may no longer apply. */
  editedSince: boolean
}

export interface CanaryRunRow {
  id: number
  trigger: CanaryTrigger
  status: 'running' | 'completed' | 'skipped' | 'failed'
  skipReason: string | null
  total: number
  passed: number
  failed: number
  errored: number
  startedAt: string
  finishedAt: string | null
}

const canaryColumns = {
  id: kbCanaryQuestions.id,
  question: kbCanaryQuestions.question,
  mustInclude: kbCanaryQuestions.mustInclude,
  mustNotInclude: kbCanaryQuestions.mustNotInclude,
  note: kbCanaryQuestions.note,
  createdAt: kbCanaryQuestions.createdAt,
  updatedAt: kbCanaryQuestions.updatedAt,
  driftState: kbCanaryQuestions.driftState,
}

const runColumns = {
  id: kbCanaryRuns.id,
  trigger: kbCanaryRuns.trigger,
  status: kbCanaryRuns.status,
  skipReason: kbCanaryRuns.skipReason,
  total: kbCanaryRuns.total,
  passed: kbCanaryRuns.passed,
  failed: kbCanaryRuns.failed,
  errored: kbCanaryRuns.errored,
  startedAt: kbCanaryRuns.startedAt,
  finishedAt: kbCanaryRuns.finishedAt,
}

/** The workspace's canaries, oldest first. */
export async function listCanaries(orgId: number): Promise<CanaryRow[]> {
  return getDb().select(canaryColumns).from(kbCanaryQuestions).where(eq(kbCanaryQuestions.orgId, orgId)).orderBy(kbCanaryQuestions.id)
}

/** Each canary with its most recent result, and the workspace's latest run. */
export async function listCanariesWithResults(
  orgId: number
): Promise<{ canaries: (CanaryRow & { lastResult: CanaryLastResult | null })[]; latestRun: CanaryRunRow | null }> {
  const canaries = await listCanaries(orgId)
  const latestRun = await getLatestCanaryRun(orgId)
  if (canaries.length === 0) return { canaries: [], latestRun }

  const results = await getDb()
    .selectDistinctOn([kbCanaryResults.canaryId], {
      canaryId: kbCanaryResults.canaryId,
      runId: kbCanaryResults.runId,
      outcome: kbCanaryResults.outcome,
      missing: kbCanaryResults.missing,
      stale: kbCanaryResults.stale,
      articleIds: kbCanaryResults.articleIds,
      checkedAt: kbCanaryResults.createdAt,
    })
    .from(kbCanaryResults)
    .where(
      and(
        eq(kbCanaryResults.orgId, orgId),
        inArray(
          kbCanaryResults.canaryId,
          canaries.map((c) => c.id)
        )
      )
    )
    .orderBy(kbCanaryResults.canaryId, desc(kbCanaryResults.runId))

  const byCanary = new Map(results.map((r) => [r.canaryId, r]))
  return {
    latestRun,
    canaries: canaries.map((c) => {
      const r = byCanary.get(c.id)
      return {
        ...c,
        lastResult: r
          ? {
              runId: r.runId,
              outcome: r.outcome,
              missing: r.missing,
              stale: r.stale,
              articleIds: r.articleIds,
              checkedAt: r.checkedAt,
              editedSince: new Date(c.updatedAt).getTime() > new Date(r.checkedAt).getTime(),
            }
          : null,
      }
    }),
  }
}

export async function countCanaries(orgId: number): Promise<number> {
  const [row] = await getDb()
    .select({ n: sql<number>`count(*)::int` })
    .from(kbCanaryQuestions)
    .where(eq(kbCanaryQuestions.orgId, orgId))
  return row?.n ?? 0
}

/**
 * Adds a canary unless the workspace already has MAX_CANARIES_PER_ORG. The
 * count and the insert share a transaction holding a per-workspace lock, so
 * two requests at once can't both squeeze past the cap.
 */
export async function createCanaryWithinCap(
  orgId: number,
  input: CanaryInput,
  createdBy: number | null
): Promise<{ ok: true; canary: CanaryRow } | { ok: false; reason: 'cap' }> {
  return getDb().transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${CANARY_CAP_LOCK_CLASS}, ${orgId})`)
    const [count] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(kbCanaryQuestions)
      .where(eq(kbCanaryQuestions.orgId, orgId))
    if ((count?.n ?? 0) >= MAX_CANARIES_PER_ORG) return { ok: false as const, reason: 'cap' as const }
    const [canary] = await tx
      .insert(kbCanaryQuestions)
      .values({ orgId, ...input, createdBy })
      .returning(canaryColumns)
    return { ok: true as const, canary }
  })
}

/**
 * Replaces a canary's fields. Null when it doesn't exist in this workspace.
 * An edited canary is checking something new, so it has to pass again before
 * a failure counts as drift.
 */
export async function updateCanary(orgId: number, id: number, input: CanaryInput): Promise<CanaryRow | null> {
  const [row] = await getDb()
    .update(kbCanaryQuestions)
    .set({ ...input, driftState: 'new', updatedAt: sql`now()` })
    .where(and(eq(kbCanaryQuestions.id, id), eq(kbCanaryQuestions.orgId, orgId)))
    .returning(canaryColumns)
  return row ?? null
}

/** Removes a canary and its results. False when it doesn't exist in this workspace. */
export async function deleteCanary(orgId: number, id: number): Promise<boolean> {
  const rows = await getDb()
    .delete(kbCanaryQuestions)
    .where(and(eq(kbCanaryQuestions.id, id), eq(kbCanaryQuestions.orgId, orgId)))
    .returning({ id: kbCanaryQuestions.id })
  return rows.length > 0
}

export async function getLatestCanaryRun(orgId: number): Promise<CanaryRunRow | null> {
  const [row] = await getDb()
    .select(runColumns)
    .from(kbCanaryRuns)
    .where(eq(kbCanaryRuns.orgId, orgId))
    .orderBy(desc(kbCanaryRuns.id))
    .limit(1)
  return row ?? null
}

/**
 * Opens a run, or returns null when one is already running for the workspace.
 * A run left 'running' for longer than CANARY_RUN_STALE_MS is closed as failed
 * first, so a crashed worker never blocks later runs.
 */
export async function startCanaryRun(input: {
  orgId: number
  trigger: CanaryTrigger
  syncJobId?: number | null
  startedBy?: number | null
}): Promise<number | null> {
  const db = getDb()
  await db
    .update(kbCanaryRuns)
    .set({ status: 'failed', skipReason: 'The run did not finish.', finishedAt: sql`now()` })
    .where(
      and(
        eq(kbCanaryRuns.orgId, input.orgId),
        eq(kbCanaryRuns.status, 'running'),
        lt(kbCanaryRuns.startedAt, sql`now() - (${CANARY_RUN_STALE_MS}::double precision * interval '1 millisecond')`)
      )
    )
  const rows = await db
    .insert(kbCanaryRuns)
    .values({
      orgId: input.orgId,
      trigger: input.trigger,
      syncJobId: input.syncJobId ?? null,
      startedBy: input.startedBy ?? null,
    })
    .onConflictDoNothing()
    .returning({ id: kbCanaryRuns.id })
  return rows[0]?.id ?? null
}

export async function recordCanaryResult(input: {
  runId: number
  orgId: number
  canaryId: number
  outcome: CanaryOutcome
  missing?: string[]
  stale?: CanaryStaleHit[]
  articleIds?: number[]
}): Promise<void> {
  await getDb()
    .insert(kbCanaryResults)
    .values({
      runId: input.runId,
      orgId: input.orgId,
      canaryId: input.canaryId,
      outcome: input.outcome,
      missing: input.missing ?? [],
      stale: input.stale ?? [],
      articleIds: input.articleIds ?? [],
    })
    .onConflictDoNothing()
}

export async function finishCanaryRun(
  runId: number,
  orgId: number,
  input: {
    status: 'completed' | 'skipped' | 'failed'
    skipReason?: string | null
    total: number
    passed: number
    failed: number
    errored: number
  }
): Promise<void> {
  await getDb()
    .update(kbCanaryRuns)
    .set({ ...input, skipReason: input.skipReason ?? null, finishedAt: sql`now()` })
    .where(and(eq(kbCanaryRuns.id, runId), eq(kbCanaryRuns.orgId, orgId)))
}

/** Keeps the newest CANARY_RUNS_KEPT runs for the workspace; results go with their runs. */
export async function pruneCanaryRuns(orgId: number, keep = CANARY_RUNS_KEPT): Promise<void> {
  await getDb().execute(sql`
    DELETE FROM kb_canary_runs
    WHERE org_id = ${orgId}
      AND status <> 'running'
      AND id NOT IN (
        SELECT id FROM kb_canary_runs WHERE org_id = ${orgId} ORDER BY id DESC LIMIT ${keep}
      )
  `)
}

/**
 * Titles of the workspace's articles with these ids, for naming the article
 * behind a failing canary. Ids from another workspace, or of deleted
 * articles, are simply absent.
 */
export async function getCanaryArticleTitles(orgId: number, ids: number[]): Promise<Record<number, string>> {
  const unique = [...new Set(ids)].filter((id) => Number.isInteger(id) && id > 0)
  if (unique.length === 0) return {}
  const rows = await getDb()
    .select({ id: kbArticles.id, question: kbArticles.question })
    .from(kbArticles)
    .where(and(eq(kbArticles.orgId, orgId), inArray(kbArticles.id, unique)))
  return Object.fromEntries(rows.map((r) => [r.id, r.question]))
}

/**
 * Moves one canary's alert state after a judged result (see nextDriftState)
 * and returns whether this call raised the drift alert. The update only
 * applies while the canary still has the state and the edit time the check
 * started from, so a canary edited during the run is left alone and two
 * checks can never both claim the same alert.
 *
 * A canary that passes again also loses its daily email marker
 * (drift_reported_at and the run id), so its next drift is listed again.
 */
export async function applyCanaryDrift(
  orgId: number,
  canary: Pick<CanaryRow, 'id' | 'driftState' | 'updatedAt'>,
  outcome: CanaryOutcome,
  automatic: boolean
): Promise<boolean> {
  const next = nextDriftState(canary.driftState, outcome, automatic)
  if (next.state === canary.driftState) return false
  const rows = await getDb()
    .update(kbCanaryQuestions)
    .set(
      next.state === 'passing'
        ? { driftState: next.state, driftReportedAt: null, driftReportedRunId: null }
        : { driftState: next.state }
    )
    .where(
      and(
        eq(kbCanaryQuestions.id, canary.id),
        eq(kbCanaryQuestions.orgId, orgId),
        eq(kbCanaryQuestions.driftState, canary.driftState),
        sql`${kbCanaryQuestions.updatedAt} = ${canary.updatedAt}::timestamptz`
      )
    )
    .returning({ id: kbCanaryQuestions.id })
  return next.alert && rows.length > 0
}

/** Whether the workspace holds automatic replies while a canary question fails. */
export async function getCanaryHoldSetting(orgId: number): Promise<boolean> {
  const [row] = await getDb().select({ on: orgs.canaryHoldsAutoReplies }).from(orgs).where(eq(orgs.id, orgId))
  return row?.on ?? false
}

export async function setCanaryHoldSetting(orgId: number, on: boolean): Promise<void> {
  await getDb().update(orgs).set({ canaryHoldsAutoReplies: on }).where(eq(orgs.id, orgId))
}

/**
 * The canaries whose latest result is a failure that still applies (recorded
 * after the canary's last edit). A result that could not be checked does not
 * count.
 */
const failingNow = (orgId: number) => sql`
  SELECT 1
  FROM kb_canary_questions q
  JOIN LATERAL (
    SELECT r.outcome, r.created_at
    FROM kb_canary_results r
    WHERE r.canary_id = q.id
    ORDER BY r.run_id DESC
    LIMIT 1
  ) latest ON true
  WHERE q.org_id = ${orgId}
    AND latest.outcome = 'fail'
    AND latest.created_at >= q.updated_at
`

/**
 * Whether automatic replies are being held right now: the workspace switched
 * the hold on and at least one canary question is failing. One query, run
 * once per ticket on the reply path.
 */
export async function canaryHoldActive(orgId: number): Promise<boolean> {
  const rows = await getDb().execute(sql`
    SELECT (o.canary_holds_auto_replies AND EXISTS (${failingNow(orgId)})) AS held
    FROM orgs o
    WHERE o.id = ${orgId}
  `)
  const first = (rows as unknown as { held: boolean | null }[])[0]
  return first?.held === true
}
