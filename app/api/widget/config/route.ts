import { NextResponse } from 'next/server'
import { getOrgByWidgetSlug, getOrgByWidgetToken, type WidgetOrg } from '@/lib/db/queries/widgets'
import { orgHasFeature } from '@/lib/billing/entitlements-server'
import { getWidgetLogoVersion } from '@/lib/db/queries/widget-logos'
import { widgetLogoVersionNumber } from '@/lib/widget/logo'
import { rateLimitShared } from '@/lib/ratelimit'
import { clientIp } from '@/lib/http/client-ip'
import { verifyOriginProxy } from '@/lib/http/origin-guard'
import {
  DEFAULT_WIDGET_DISPLAY,
  resolveWidgetDisplay,
  type WidgetDisplaySettings,
} from '@/lib/widget/display-settings'
import { WIDGET_TOKEN_PATTERN, isWidgetSlug } from '@/lib/widget/slug'
import { logger } from '@/lib/logger'
import { siteChatWidgetId } from '@/lib/site'

const MOD = 'api/widget/config'

// The embed script calls this once per page view, so the limits are set for a
// busy site behind one address (an office, a school) rather than for one person.
// Per-IP bounds a single caller; per-identifier bounds hammering one widget
// from many addresses. Both counters are charged on every request, so the
// stricter one always wins.
const IP_MAX = 120
const IP_WINDOW_MS = 60_000
const ID_MAX = 1_200
const ID_WINDOW_MS = 60_000

// Shared-cache freshness. This is also how long a rotated token, or a changed
// slug, takes to reach pages that already cached the old answer, so it is kept
// short; stale-while-revalidate keeps the page fast while it refreshes.
const CACHEABLE = 'public, max-age=60, s-maxage=60, stale-while-revalidate=300'
const UNCACHEABLE = 'no-store'

// The response carries nothing private and is read by a script running on the
// customer's own site, so any origin may read it. No credentials are involved.
const CORS = { 'Access-Control-Allow-Origin': '*' }

interface ConfigBody {
  /** The widget token the script should load the chat panel with, when the id named a live widget. */
  token: string | null
  display: WidgetDisplaySettings
  /** Set only for this instance's own site chat, which counts how it is used. */
  countUsage?: true
}

function respond(body: ConfigBody, cacheControl: string, status = 200): NextResponse {
  return NextResponse.json(body, { status, headers: { ...CORS, 'Cache-Control': cacheControl } })
}

// Harmless: today's look and no token. Used for anything unknown, expired or
// malformed, so the script never meets an error it has to understand.
function defaults(cacheControl: string, status = 200): NextResponse {
  return respond({ token: null, display: { ...DEFAULT_WIDGET_DISPLAY } }, cacheControl, status)
}

async function findOrg(id: string): Promise<WidgetOrg | null> {
  if (WIDGET_TOKEN_PATTERN.test(id)) return getOrgByWidgetToken(id)
  if (isWidgetSlug(id)) return getOrgByWidgetSlug(id)
  return null
}

/**
 * Public lookup for the embed script: given the `data-widget-id` from the
 * install snippet (a widget token or a stable slug), returns the token to load
 * the chat panel with and how this business wants the widget to look.
 */
export async function GET(request: Request): Promise<Response> {
  // Before clientIp() below trusts the proxy-supplied client-IP header.
  const originRejection = verifyOriginProxy(request)
  if (originRejection) return originRejection

  const id = new URL(request.url).searchParams.get('id')?.trim() ?? ''

  // Rejected on shape before the value becomes rate-limit key material or a
  // database parameter: the limiter persists whatever key it is given.
  if (!WIDGET_TOKEN_PATTERN.test(id) && !isWidgetSlug(id)) return defaults(CACHEABLE)

  try {
    const ip = clientIp(request)
    const [ipLimit, idLimit] = await Promise.all([
      rateLimitShared(`widget-config-ip:${ip}`, IP_MAX, IP_WINDOW_MS),
      rateLimitShared(`widget-config-id:${id}`, ID_MAX, ID_WINDOW_MS),
    ])
    if (!ipLimit.ok || !idLimit.ok) {
      // A throttled answer must not be cached: it would turn one noisy caller
      // into a lookup failure for everyone behind the same edge.
      return defaults(UNCACHEABLE, 429)
    }

    const org = await findOrg(id)
    if (!org) return defaults(CACHEABLE)

    // The resolver limits what a business chose to what its plan includes: a
    // brand color is served only on a plan with customization, and everyone
    // else gets the default look.
    const customization = await orgHasFeature(org.id, 'white_label_widget')
    const logo = customization ? await getWidgetLogoVersion(org.id) : null
    // The page sends the id it was mounted with, which is what the usage route compares.
    const countUsage = siteChatWidgetId() === id
    return respond(
      {
        ...(countUsage ? { countUsage: true as const } : {}),
        token: org.widget_token,
        display: resolveWidgetDisplay(
          {
            windowSize: org.widget_appearance.windowSize,
            bubbleSide: org.widget_appearance.bubbleSide,
            bubbleColor: org.widget_appearance.brandColor,
            logoVersion: logo && org.widget_token ? widgetLogoVersionNumber(logo.etag) : null,
          },
          { customization }
        ),
      },
      CACHEABLE
    )
  } catch (error) {
    // A failed lookup must degrade to today's look, not an error page; the
    // script treats a missing token as "use the id as given".
    logger.error('widget config lookup failed', { module: MOD, error })
    return defaults(UNCACHEABLE, 503)
  }
}
