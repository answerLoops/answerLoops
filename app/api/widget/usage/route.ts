import { countWidgetUsage } from '@/lib/db/queries/widget-usage'
import { rateLimitShared } from '@/lib/ratelimit'
import { readBodyCapped } from '@/lib/http/read-body-capped'
import { clientIp } from '@/lib/http/client-ip'
import { verifyOriginProxy } from '@/lib/http/origin-guard'
import { widgetApiCallRejection } from '@/lib/widget/fetch-metadata'
import { siteChatWidgetId } from '@/lib/site'
import { isWidgetUsageArea, isWidgetUsageEvent } from '@/lib/widget/usage-events'
import { logger } from '@/lib/logger'

const MOD = 'api/widget/usage'

// At most four counts per page view, so this allows a busy shared address.
const IP_MAX = 120
const IP_WINDOW_MS = 60_000
const MAX_BODY_BYTES = 1024

/**
 * Adds one to a daily total for the instance's own site chat. Sent by
 * public/widget.js, only when the config lookup asks for it. Any other widget
 * id is accepted and ignored.
 */
export async function POST(request: Request) {
  const originRejection = verifyOriginProxy(request)
  if (originRejection) return originRejection

  const callRejection = widgetApiCallRejection(request)
  if (callRejection) return callRejection

  const raw = await readBodyCapped(request, MAX_BODY_BYTES)
  if (raw === null) return new Response('Request body too large', { status: 413 })

  let body: unknown
  try {
    body = JSON.parse(raw)
  } catch {
    return new Response('Invalid JSON', { status: 400 })
  }
  const { widgetId, event, area } = (body ?? {}) as { widgetId?: unknown; event?: unknown; area?: unknown }
  if (!isWidgetUsageEvent(event) || !isWidgetUsageArea(area)) return new Response('Invalid event', { status: 400 })

  const siteWidget = siteChatWidgetId()
  if (!siteWidget || widgetId !== siteWidget) return new Response(null, { status: 204 })

  const limit = await rateLimitShared(`widget-usage-ip:${clientIp(request)}`, IP_MAX, IP_WINDOW_MS)
  if (!limit.ok) return new Response('Too many requests', { status: 429 })

  try {
    await countWidgetUsage(area, event)
  } catch (error) {
    logger.error('widget usage count failed', { module: MOD, error })
    return new Response(null, { status: 503 })
  }
  return new Response(null, { status: 204 })
}
