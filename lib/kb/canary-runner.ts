import { embedText, assertEmbeddingAvailable } from '@/lib/ai/embed'
import { NoAIProviderConfiguredError } from '@/lib/ai/models'
import { aiUnavailableMessage } from '@/lib/ai/errors'
import { getKBContext } from '@/lib/db/queries/kb'
import {
  applyCanaryDrift,
  finishCanaryRun,
  listCanaries,
  pruneCanaryRuns,
  recordCanaryResult,
  startCanaryRun,
  type CanaryTrigger,
} from '@/lib/db/queries/kb-canaries'
import { ANSWER_CONTEXT_ARTICLES } from '@/lib/kb/answer-context'
import { judgeCanary, type CanaryRunSummary } from '@/lib/kb/canary'
import { alertCanaryDrift, type DriftedCanary } from '@/lib/kb/canary-alerts'
import { logger } from '@/lib/logger'

const MOD = 'kb/canary-runner'

const NO_PROVIDER = 'no AI provider is available for this workspace right now.'

/**
 * Runs every canary question in a workspace through the live answer path's
 * retrieval and records the results.
 *
 * Each canary's question is embedded with the workspace's embedding model
 * (embedText, as the answer paths do) and looked up with getKBContext and
 * ANSWER_CONTEXT_ARTICLES, so only published, embedded, current articles the
 * assistant would actually be given are judged. Embedding calls are metered
 * like any other.
 *
 * A canary that passed before and fails on a check that followed a sync or an
 * embedding change raises one drift alert (bell and email to owners and
 * admins); see nextDriftState for the rules.
 *
 * Never throws. A sync or re-embed calls this after its own work is done, and
 * nothing here may fail that work: an unexpected error is logged and the run
 * is recorded as failed. Returns null when the workspace has no canaries, or
 * when another run is already going (that run will report instead).
 */
export async function runCanaries(
  orgId: number,
  opts: { trigger: CanaryTrigger; syncJobId?: number | null; startedBy?: number | null }
): Promise<CanaryRunSummary | null> {
  let runId: number | null = null
  const tally = { total: 0, passed: 0, failed: 0, errored: 0 }
  const automatic = opts.trigger !== 'manual'
  const drifted: DriftedCanary[] = []
  // Drift bookkeeping is best-effort: a failure here is logged and never
  // changes the check's own result.
  const trackDrift = async (canary: Parameters<typeof applyCanaryDrift>[1], outcome: 'pass' | 'fail' | 'error') => {
    try {
      return await applyCanaryDrift(orgId, canary, outcome, automatic)
    } catch (err) {
      logger.warn('canary alert state could not be updated', { module: MOD, orgId, canaryId: canary.id, error: err })
      return false
    }
  }
  try {
    const canaries = await listCanaries(orgId)
    if (canaries.length === 0) return null

    runId = await startCanaryRun({ orgId, trigger: opts.trigger, syncJobId: opts.syncJobId, startedBy: opts.startedBy })
    if (runId === null) {
      logger.info('canary run already in progress — not starting another', { module: MOD, orgId, trigger: opts.trigger })
      return null
    }
    tally.total = canaries.length

    try {
      await assertEmbeddingAvailable(orgId)
    } catch (err) {
      if (err instanceof NoAIProviderConfiguredError) {
        const reason = aiUnavailableMessage(err, NO_PROVIDER)
        await finishCanaryRun(runId, orgId, { status: 'skipped', skipReason: reason, ...tally })
        return { runId, status: 'skipped', ...tally, reason }
      }
      throw err
    }

    for (const canary of canaries) {
      let vector: number[]
      try {
        vector = await embedText(canary.question, orgId)
      } catch (err) {
        if (err instanceof NoAIProviderConfiguredError) {
          // The allowance ran out part way through: the rest can't be checked.
          const reason = aiUnavailableMessage(err, NO_PROVIDER)
          await finishCanaryRun(runId, orgId, { status: 'skipped', skipReason: reason, ...tally })
          return { runId, status: 'skipped', ...tally, reason }
        }
        logger.warn('canary question could not be embedded', { module: MOD, orgId, canaryId: canary.id, error: err })
        await recordCanaryResult({ runId, orgId, canaryId: canary.id, outcome: 'error' })
        tally.errored++
        continue
      }

      const context = await getKBContext(vector, ANSWER_CONTEXT_ARTICLES, orgId)
      const material = context.map((a) => ({ articleId: a.articleId!, text: `${a.summary}\n${a.answer}` }))
      const judgement = judgeCanary(material, canary.mustInclude, canary.mustNotInclude)
      await recordCanaryResult({
        runId,
        orgId,
        canaryId: canary.id,
        outcome: judgement.outcome,
        missing: judgement.missing,
        stale: judgement.stale,
        articleIds: material.map((m) => m.articleId),
      })
      if (judgement.outcome === 'pass') tally.passed++
      else tally.failed++
      if (await trackDrift(canary, judgement.outcome)) {
        drifted.push({ canaryId: canary.id, question: canary.question, missing: judgement.missing, stale: judgement.stale })
      }
    }

    await finishCanaryRun(runId, orgId, { status: 'completed', ...tally })
    await pruneCanaryRuns(orgId).catch((err) => logger.warn('old canary runs could not be pruned', { module: MOD, orgId, error: err }))
    logger.info('canary run done', { module: MOD, orgId, runId, trigger: opts.trigger, ...tally })
    return { runId, status: 'completed', ...tally, reason: null }
  } catch (err) {
    logger.error('canary run failed', { module: MOD, orgId, runId, trigger: opts.trigger, error: err })
    if (runId !== null) {
      await finishCanaryRun(runId, orgId, { status: 'failed', skipReason: 'Something went wrong while checking.', ...tally }).catch(
        (finishErr) => logger.error('canary run could not be closed', { module: MOD, orgId, runId, error: finishErr })
      )
    }
    return { runId, status: 'failed', ...tally, reason: 'Something went wrong while checking.' }
  } finally {
    // Every alert claimed during the check goes out, however the check ended
    // (a provider can disappear part way through). alertCanaryDrift never throws.
    await alertCanaryDrift(orgId, drifted)
  }
}
