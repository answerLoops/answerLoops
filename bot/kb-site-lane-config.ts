import type { KbSiteSliceProcessor } from './kb-site-lane'

export type SiteLaneSetup =
  | { start: true; run: KbSiteSliceProcessor }
  | { start: false; reason: 'bot_secret_missing' }

/** The bot dispatches imports. The app validates and enforces their budgets. */
export function setUpSiteLane(
  env: Readonly<Record<string, string | undefined>>,
  fetchImpl: typeof fetch = fetch,
): SiteLaneSetup {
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
