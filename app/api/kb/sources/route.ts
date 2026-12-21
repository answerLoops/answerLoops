import { z } from 'zod'
import { requireOrgAccess } from '@/lib/auth/org'
import { countKBSourceTotals, InvalidCursorError, listKBSourcesPage } from '@/lib/db/queries/kb-sources'
import { logger } from '@/lib/logger'
import { getRequestId } from '@/lib/request-id'

export const dynamic = 'force-dynamic'

const MOD = 'api/kb/sources'
const DEFAULT_LIMIT = 50
const MAX_LIMIT = 100

// A missing or empty limit uses the default and a whole number is clamped to
// 1..100. Anything that is not a whole number is rejected.
const Limit = z
  .string()
  .regex(/^-?\d{1,9}$/)
  .transform((v) => Math.min(MAX_LIMIT, Math.max(1, Number(v))))

const Query = z.object({
  limit: Limit.optional(),
  cursor: z.string().max(200).optional(),
})

// The file types the list can be narrowed to, one at a time or several at once.
const KNOWN_FILE_TYPES = new Set(['pdf', 'docx', 'md', 'txt', 'csv', 'url', 'github', 'github-discussion', 'notion'])

const badRequest = (error: string) => Response.json({ error }, { status: 400 })

export async function GET(request: Request) {
  try {
    const access = await requireOrgAccess()
    if (!access.ok) return Response.json({ error: access.error }, { status: 401 })
    const orgId = access.orgId

    // Empty values count as absent so `?cursor=&limit=&type=` reads as the first page.
    const params: Record<string, string> = {}
    const searchParams = new URL(request.url).searchParams
    for (const [key, value] of searchParams) {
      if (key !== 'type' && value !== '' && !(key in params)) params[key] = value
    }
    // `type` may repeat (?type=pdf&type=md) or be a comma list (?type=pdf,md).
    const types = [...new Set(searchParams.getAll('type').flatMap((v) => v.split(',')).filter((v) => v !== ''))]
    const parsed = Query.safeParse(params)
    if (!parsed.success) return badRequest('Invalid list options.')
    if (!types.every((t) => KNOWN_FILE_TYPES.has(t))) return badRequest('Invalid list options.')
    const { cursor } = parsed.data
    const type = types.length === 0 ? undefined : types
    const limit = parsed.data.limit ?? DEFAULT_LIMIT

    // Totals describe the whole list, so only an unfiltered first page carries them.
    const [page, totals] = await Promise.all([
      listKBSourcesPage(orgId, { limit, cursor, fileType: type }),
      cursor === undefined && type === undefined ? countKBSourceTotals(orgId) : Promise.resolve(undefined),
    ])
    return Response.json(totals ? { ...page, totals } : page)
  } catch (err) {
    if (err instanceof InvalidCursorError) return badRequest('Invalid page cursor.')
    logger.error('failed to list KB sources', { module: MOD, requestId: getRequestId(request), error: err })
    return Response.json({ error: 'Internal server error' }, { status: 500 })
  }
}
