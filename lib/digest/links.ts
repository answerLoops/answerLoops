import { safeReturnPath } from '@/lib/auth/return-path'
import { appOrigin } from '@/lib/site'

/**
 * The dashboard pages the daily email links to. A link opens through
 * /go/<orgId> (app/go/[target]/route.ts), which moves the person's session to
 * that workspace before opening the page, so a member of several workspaces
 * lands on the right one.
 */
export const DIGEST_LINK_PATHS = ['/tickets', '/leads', '/kb', '/ai-chat', '/integrations', '/dashboard'] as const

const PLACEHOLDER_ORIGIN = 'https://placeholder.invalid'

/**
 * Whether `path` is a same-origin path whose pathname is one of
 * DIGEST_LINK_PATHS or sits under one of them. The query is kept, so
 * `/kb?tab=canaries` qualifies.
 */
export function isDigestLinkPath(path: string): boolean {
  const safe = safeReturnPath(path)
  if (!safe) return false
  const { pathname } = new URL(safe, PLACEHOLDER_ORIGIN)
  return DIGEST_LINK_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`))
}

/**
 * The absolute link the daily email uses to open `path` in workspace `orgId`.
 *
 * Throws for a path outside DIGEST_LINK_PATHS, an org id that is not a
 * positive integer, or a deployment with no app origin configured: an email
 * link has to be absolute, and a wrong one is better caught when the email is
 * built than when someone clicks it.
 */
export function digestLink(orgId: number, path: string): string {
  if (!Number.isInteger(orgId) || orgId < 1) throw new Error(`digestLink: org id must be a positive integer, got ${orgId}`)
  if (!isDigestLinkPath(path)) throw new Error(`digestLink: ${path} is not a daily email link path`)
  const origin = appOrigin()
  if (!origin) throw new Error('digestLink: APP_URL is not configured')
  return `${origin}/go/${orgId}?to=${encodeURIComponent(path)}`
}
