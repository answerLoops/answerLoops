import { z } from 'zod'
import { requireOrgAccess } from '@/lib/auth/org'
import {
  countArticleReviewStates,
  decodeArticleCursor,
  getListedArticle,
  InvalidArticleCursorError,
  MAX_ARTICLE_ID,
  listArticlesPage,
} from '@/lib/db/queries/kb-list'
import { logger } from '@/lib/logger'
import { getRequestId } from '@/lib/request-id'

export const dynamic = 'force-dynamic'

const MOD = 'api/kb'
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
  sort: z.enum(['newest', 'oldest']).default('newest'),
  review: z.enum(['all', 'needs_review', 'superseded']).default('all'),
  // Only "1" turns the resolutions-only view on; any other value leaves it off.
  resolutions: z.string().optional(),
  // A single article by id, for links to an article that is not on a loaded page.
  article: z
    .string()
    .regex(/^[1-9]\d{0,9}$/)
    .transform(Number)
    .refine((n) => n <= MAX_ARTICLE_ID)
    .optional(),
})

const badRequest = (error: string) => Response.json({ error }, { status: 400 })

export async function GET(request: Request) {
  try {
    const access = await requireOrgAccess()
    if (!access.ok) return Response.json({ error: access.error }, { status: 401 })

    // Empty values count as absent so `?cursor=&limit=` reads as the first page.
    const params: Record<string, string> = {}
    for (const [key, value] of new URL(request.url).searchParams) {
      if (value !== '' && !(key in params)) params[key] = value
    }
    const parsed = Query.safeParse(params)
    if (!parsed.success) return badRequest('Invalid list options.')
    const { cursor, sort, review } = parsed.data
    const limit = parsed.data.limit ?? DEFAULT_LIMIT
    const resolutionsOnly = parsed.data.resolutions === '1'

    // Whether this viewer may open an article's recent answers (owners and
    // admins only; the answers route enforces it too). Superseding and
    // restoring are limited to the same roles.
    const canViewAnswers = access.role === 'owner' || access.role === 'admin'
    const canSupersede = canViewAnswers

    // A single-article request ignores the paging, sort and filter options.
    if (parsed.data.article !== undefined) {
      const found = await getListedArticle(access.orgId, parsed.data.article)
      const single = found ? [{ ...found, can_view_answers: canViewAnswers, can_supersede: canSupersede }] : []
      return Response.json({ articles: single, nextCursor: null })
    }

    // Checked here so a bad cursor is refused before any query runs.
    if (cursor !== undefined && decodeArticleCursor(cursor) === null) return badRequest('Invalid page cursor.')

    // Counts describe the whole list, so only the first page carries them.
    const [page, counts] = await Promise.all([
      listArticlesPage(access.orgId, { limit, cursor, sort, reviewFilter: review, resolutionsOnly }),
      cursor === undefined ? countArticleReviewStates(access.orgId, { resolutionsOnly }) : Promise.resolve(undefined),
    ])
    const articles = page.articles.map((a) => ({ ...a, can_view_answers: canViewAnswers, can_supersede: canSupersede }))
    return Response.json(counts ? { articles, nextCursor: page.nextCursor, counts } : { articles, nextCursor: page.nextCursor })
  } catch (err) {
    if (err instanceof InvalidArticleCursorError) return badRequest('Invalid page cursor.')
    logger.error('failed to list KB articles', { module: MOD, requestId: getRequestId(request), error: err })
    return Response.json({ error: 'Internal server error' }, { status: 500 })
  }
}
