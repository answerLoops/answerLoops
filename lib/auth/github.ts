import { logger } from '@/lib/logger'

export interface GitHubUserinfoContext {
  tokens: { access_token?: string }
  provider: { userinfo?: { url?: string } }
}

export type GitHubResolvedProfile = {
  id: number
  login: string
  name: string | null
  avatar_url: string | null
  email: string | null
  email_verified: boolean
  api_error?: false
} | {
  api_error: true
  id?: never
  login?: never
  name?: never
  avatar_url?: never
  email: null
  email_verified: false
}

interface GitHubEmailRecord {
  email: string
  primary: boolean
  verified: boolean
}

function isValidEmailRecord(item: unknown): item is GitHubEmailRecord {
  if (!item || typeof item !== 'object') return false
  const rec = item as Record<string, unknown>
  return (
    typeof rec.email === 'string' &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rec.email.trim()) &&
    typeof rec.primary === 'boolean' &&
    typeof rec.verified === 'boolean'
  )
}

function apiFailure(): GitHubResolvedProfile {
  return { api_error: true, email: null, email_verified: false }
}

/** Retrieves the GitHub profile and its verified primary email. */
export async function fetchGitHubProfile(
  context: GitHubUserinfoContext,
  customFetch: typeof fetch = fetch,
): Promise<GitHubResolvedProfile> {
  const { tokens, provider } = context
  if (!tokens?.access_token) return apiFailure()

  const headers = {
    Authorization: `Bearer ${tokens.access_token}`,
    'User-Agent': 'answerLoops',
    Accept: 'application/vnd.github+json',
  }

  async function request(url: string, endpoint: string, label: string): Promise<unknown> {
    let response: Response
    try {
      response = await customFetch(url, { headers, signal: AbortSignal.timeout(10_000) })
    } catch {
      logger.error(`GitHub ${label} request threw network error`, { module: 'auth/github', endpoint })
      return undefined
    }
    if (!response.ok) {
      logger.error(`GitHub ${label} request returned non-OK status`, {
        module: 'auth/github', endpoint, status: response.status,
      })
      return undefined
    }
    try {
      return await response.json()
    } catch {
      logger.error(`GitHub ${label} response was malformed JSON`, { module: 'auth/github', endpoint })
      return undefined
    }
  }

  const [rawProfile, rawEmails] = await Promise.all([
    request(provider.userinfo?.url ?? 'https://api.github.com/user', '/user', 'user profile'),
    request('https://api.github.com/user/emails', '/user/emails', 'user emails'),
  ])
  if (!rawProfile || typeof rawProfile !== 'object' || Array.isArray(rawProfile)) {
    if (rawProfile !== undefined) {
      logger.error('GitHub user profile response was invalid', { module: 'auth/github', endpoint: '/user' })
    }
    return apiFailure()
  }
  const profile = rawProfile as Record<string, unknown>
  if (
    typeof profile.id !== 'number' || !Number.isSafeInteger(profile.id) || profile.id <= 0 ||
    typeof profile.login !== 'string' || !profile.login.trim() ||
    (profile.name != null && typeof profile.name !== 'string') ||
    (profile.avatar_url != null && typeof profile.avatar_url !== 'string')
  ) {
    logger.error('GitHub user profile response was invalid', { module: 'auth/github', endpoint: '/user' })
    return apiFailure()
  }

  if (!Array.isArray(rawEmails)) {
    if (rawEmails !== undefined) {
      logger.error('GitHub user emails response was not an array', { module: 'auth/github', endpoint: '/user/emails' })
    }
    return apiFailure()
  }
  if (!rawEmails.every(isValidEmailRecord) || rawEmails.filter((e) => e.primary).length > 1) {
    logger.error('GitHub user emails response was invalid', { module: 'auth/github', endpoint: '/user/emails' })
    return apiFailure()
  }

  const primaryEmail = rawEmails.find((e) => e.primary)
  return {
    id: profile.id,
    login: profile.login,
    name: typeof profile.name === 'string' ? profile.name : null,
    avatar_url: typeof profile.avatar_url === 'string' ? profile.avatar_url : null,
    email: primaryEmail?.email.trim().toLowerCase() ?? null,
    email_verified: primaryEmail?.verified === true,
  }
}
