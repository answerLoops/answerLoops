import { auth, unstable_update } from '@/auth'
import { isMember } from '@/lib/db/queries/members'
import { safeReturnPath } from '@/lib/auth/return-path'
import { isDigestLinkPath } from '@/lib/digest/links'

const NO_ACCESS_PATH = '/no-access'
const FALLBACK_PATH = '/dashboard'

// Positive integer in plain decimal form, within the safe integer range.
const ORG_ID = /^[1-9]\d{0,14}$/

/**
 * A redirect with a relative Location, so the browser stays on whichever host
 * it used for the link. Never cached: where it goes depends on the session.
 */
function redirectTo(path: string): Response {
  return new Response(null, {
    status: 307,
    headers: { Location: path, 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' },
  })
}

/**
 * Opens a daily email link: GET /go/<orgId>?to=<path>.
 *
 * A signed-out visitor goes to sign in and comes back to the same link. The
 * proxy in auth.ts already does this for /go; it is repeated here so the route
 * does not depend on it. A signed-in member of the workspace has their session
 * moved to it (the jwt callback in auth.ts checks the membership again before
 * adopting it), then lands on `to` when it is one of the daily email's pages,
 * or on the dashboard otherwise. Anyone else, and any org id that is not a
 * positive integer, gets the no-access page.
 */
export async function openWorkspaceLink(request: Request, orgIdParam: string): Promise<Response> {
  const url = new URL(request.url)
  const session = await auth()
  const userId = Number(session?.user?.id)
  if (!session?.user || !Number.isInteger(userId) || userId < 1) {
    const callbackUrl = safeReturnPath(`${url.pathname}${url.search}`) ?? FALLBACK_PATH
    return redirectTo(`/login?callbackUrl=${encodeURIComponent(callbackUrl)}`)
  }

  if (!ORG_ID.test(orgIdParam)) return redirectTo(NO_ACCESS_PATH)
  const orgId = Number(orgIdParam)

  if (!(await isMember(userId, orgId))) return redirectTo(NO_ACCESS_PATH)

  if ((session as { orgId?: number }).orgId !== orgId) {
    await unstable_update({ orgId })
  }

  const to = url.searchParams.get('to')
  const target = to !== null && isDigestLinkPath(to) ? safeReturnPath(to) : null
  return redirectTo(target ?? FALLBACK_PATH)
}
