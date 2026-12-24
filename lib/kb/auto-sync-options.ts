// The choices for how often a connected knowledge-base source re-syncs on its
// own. Shared by the settings UI, the server action and the scheduler, so all
// three agree on what is allowed. The database also enforces it (migration
// 0108). Plain values only: this file is imported by client components.

export const AUTO_SYNC_INTERVAL_DAYS = [5, 10, 30] as const
export type AutoSyncIntervalDays = (typeof AUTO_SYNC_INTERVAL_DAYS)[number]

export function isAutoSyncInterval(value: unknown): value is AutoSyncIntervalDays {
  return typeof value === 'number' && (AUTO_SYNC_INTERVAL_DAYS as readonly number[]).includes(value)
}

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * When the next automatic sync is due: the last sync plus the interval. A
 * source that never synced is due now. Null when automatic sync is off.
 */
export function nextAutoSyncAt(lastSynced: string | null, intervalDays: number | null, now: Date = new Date()): Date | null {
  if (intervalDays === null) return null
  const last = lastSynced ? new Date(lastSynced) : null
  if (!last || Number.isNaN(last.getTime())) return now
  return new Date(last.getTime() + intervalDays * DAY_MS)
}
