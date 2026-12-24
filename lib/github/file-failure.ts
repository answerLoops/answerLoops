import type { RepoSyncResult } from '@/types'

/** How many unreadable files a sync result names; the count always covers all of them. */
export const MAX_NAMED_FAILURES = 20

/**
 * A short, owner-readable reason a file wasn't synced. Built from the kind of
 * failure, never from the error's own text, so nothing internal reaches the
 * page. Every reason ends the same way for the owner: the next sync tries again.
 */
export function describeFileFailure(err: unknown): string {
  if (err === null) return 'GitHub returned no content for it'
  const status = typeof (err as { status?: unknown })?.status === 'number' ? (err as { status: number }).status : null
  if (status === 404) return 'GitHub no longer has it at this commit'
  if (status === 403 || status === 429) return 'GitHub limited access while reading it'
  if (status !== null && status >= 500) return 'GitHub had a problem while reading it'
  const text = err instanceof Error ? `${err.name} ${err.message}` : String(err)
  if (/prepared statement|connection|ECONN|ETIMEDOUT|timeout|terminat|aborted|socket/i.test(text)) {
    return 'The connection dropped while saving it'
  }
  if (/embed|rate limit|api key|provider/i.test(text)) return 'The AI provider could not process it'
  return 'It could not be processed'
}

/** Counts a file as failed and, up to the cap, records which one and why. */
export function recordFileFailure(result: RepoSyncResult, path: string, err: unknown): void {
  result.failed++
  const named = result.failedFiles ?? (result.failedFiles = [])
  if (named.length < MAX_NAMED_FAILURES) named.push({ path, reason: describeFileFailure(err) })
}
