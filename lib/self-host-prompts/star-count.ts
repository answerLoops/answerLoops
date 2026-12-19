import { GITHUB_URL } from '@/lib/site'
import { logger } from '@/lib/logger'

/**
 * The repository's public star count, for the star prompt on self-hosted
 * installs.
 *
 * One request to GitHub's public API at most once an hour per server process.
 * The count is decoration: an offline or air-gapped install, a rate limit, a
 * slow network or an unexpected reply all give null, and the prompt simply
 * shows no number. A failure is remembered for a shorter while, so an install
 * with no route to GitHub does not wait on the timeout on every page view.
 */

const SUCCESS_TTL_MS = 60 * 60_000
const FAILURE_TTL_MS = 10 * 60_000
const TIMEOUT_MS = 2_000
// Generic on purpose: nothing about the install or its people is sent.
const USER_AGENT = 'answerLoops-self-hosted'

let cached: { count: number | null; expiresAt: number } | null = null
let inFlight: Promise<number | null> | null = null

/** "owner/repo" from the canonical repository URL. */
export function repoSlug(url: string = GITHUB_URL): string | null {
  const match = /^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(url)
  return match ? `${match[1]}/${match[2]}` : null
}

async function fetchCount(): Promise<number | null> {
  const slug = repoSlug()
  if (!slug) return null
  try {
    const res = await fetch(`https://api.github.com/repos/${slug}`, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': USER_AGENT },
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: 'no-store',
    })
    if (!res.ok) return null
    const body = (await res.json()) as { stargazers_count?: unknown }
    const n = body.stargazers_count
    return typeof n === 'number' && Number.isInteger(n) && n >= 0 ? n : null
  } catch (err) {
    logger.debug('star count unavailable', { module: 'self-host-prompts', error: err })
    return null
  }
}

/** The repository's star count, or null when it cannot be read right now. Never throws. */
export async function getStarCount(now: () => number = Date.now): Promise<number | null> {
  if (cached && cached.expiresAt > now()) return cached.count
  if (!inFlight) {
    inFlight = fetchCount().then((count) => {
      cached = { count, expiresAt: now() + (count === null ? FAILURE_TTL_MS : SUCCESS_TTL_MS) }
      inFlight = null
      return count
    })
  }
  return inFlight
}

/** Test hook: forget the cached count. */
export function resetStarCountCache(): void {
  cached = null
  inFlight = null
}
