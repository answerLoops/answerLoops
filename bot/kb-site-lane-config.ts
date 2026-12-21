import { readSiteImportBudgets } from '@/lib/kb/site-limits'
import type { KbSiteSliceProcessor } from './kb-site-lane'

export type SiteLaneSetup =
  | { start: true; run: KbSiteSliceProcessor }
  | { start: false; reason: 'budget_settings_missing'; missing: string[] }
  | { start: false; reason: 'bot_secret_missing' }

/**
 * Decide whether the website import lane starts. In a cloud deployment all
 * four budget variables must be set, so a missing one stops the lane instead
 * of letting imports run with no limit. Without the bot secret the app would
 * refuse every slice, so the lane stays off then too.
 */
export function setUpSiteLane(
  env: Readonly<Record<string, string | undefined>>,
  fetchImpl: typeof fetch = fetch,
): SiteLaneSetup {
  const budgets = readSiteImportBudgets(env)
  if (!budgets.ok) return { start: false, reason: 'budget_settings_missing', missing: budgets.missing }
  const secret = env.BOT_SECRET
  if (!secret) return { start: false, reason: 'bot_secret_missing' }
  const target = env.BOT_TARGET_URL ?? 'http://localhost:3000'
  return {
    start: true,
    run: async (job, signal) => {
      const res = await fetchImpl(`${target}/api/kb/sync-jobs/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${secret}` },
        body: JSON.stringify({ jobId: job.id }),
        signal,
      })
      if (!res.ok) throw new Error(`site slice request failed with status ${res.status}`)
    },
  }
}
