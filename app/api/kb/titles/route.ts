import { requireOrgAccess } from '@/lib/auth/org'
import { searchArticleTitles } from '@/lib/db/queries/kb-list'
import { rateLimitShared } from '@/lib/ratelimit'
import { logger } from '@/lib/logger'
import { getRequestId } from '@/lib/request-id'
import { TITLE_SEARCH_MAX } from '@/lib/kb/review-state'

export const dynamic = 'force-dynamic'

const MOD = 'api/kb/titles'
const MIN_QUERY_LEN = 2
const MAX_QUERY_LEN = TITLE_SEARCH_MAX
// Same budget as the KB search route: the picker calls this as the user types.
const TITLES_MAX = 60
const TITLES_WINDOW_MS = 60_000

// Finds articles by title for the replacement picker. Any workspace member who
// can open the article list may use it (no role restriction, like GET /api/kb).
export async function GET(request: Request) {
  try {
    const access = await requireOrgAccess()
    if (!access.ok) return Response.json({ error: access.error }, { status: 401 })

    const limit = await rateLimitShared(`kb-titles:${access.orgId}`, TITLES_MAX, TITLES_WINDOW_MS)
    if (!limit.ok) return Response.json({ error: 'Too many requests' }, { status: 429 })

    const q = new URL(request.url).searchParams.get('q')?.trim() ?? ''
    if (q.length < MIN_QUERY_LEN || q.length > MAX_QUERY_LEN) {
      return Response.json(
        { error: `Search text must be ${MIN_QUERY_LEN} to ${MAX_QUERY_LEN} characters.` },
        { status: 400 }
      )
    }

    const titles = await searchArticleTitles(access.orgId, q)
    return Response.json({ titles })
  } catch (err) {
    logger.error('failed to search KB article titles', { module: MOD, requestId: getRequestId(request), error: err })
    return Response.json({ error: 'Internal server error' }, { status: 500 })
  }
}
