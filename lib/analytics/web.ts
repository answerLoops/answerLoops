import { TRACKED_EVENTS } from '@/lib/analytics/events'
import { WEBSITE_PATHS } from '@/lib/marketing/website-paths'

// What website analytics may see. Only public pages are counted: the dashboard,
// the embedded chat, and pages whose address carries a token never are.

const UNTRACKED = new Set(['/unsubscribe', '/robots.txt', '/sitemap.xml', '/llms.txt', '/llms-full.txt'])
const TRACKED_PATHS = [...WEBSITE_PATHS.filter((p) => !UNTRACKED.has(p)), '/login', '/start-trial']

/** Query parameters kept on recorded addresses. Everything else is removed. */
const KEPT_PARAMS = new Set(['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'ref', 'plan', 'interval'])

export function isTrackedPath(pathname: string): boolean {
  return TRACKED_PATHS.some((p) => pathname === p || (p !== '/' && pathname.startsWith(`${p}/`)))
}

function cleanUrl(value: string, origin: string): string {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return value // not an address, e.g. the "$direct" referrer
  }
  for (const key of [...url.searchParams.keys()]) {
    if (!KEPT_PARAMS.has(key)) url.searchParams.delete(key)
  }
  url.hash = ''
  // Script files keep their names so error reports stay readable.
  if (url.origin === origin && !url.pathname.startsWith('/_next/') && !isTrackedPath(url.pathname)) url.pathname = '/'
  return url.toString()
}

const withoutQuery = (value: string) => value.replace(/[?#].*$/, '')

function cleanString(key: string, value: string, origin: string): string {
  if (/pathname$/.test(key)) return isTrackedPath(value) ? value : '/'
  if (/^https?:\/\//.test(value) && !/\s/.test(value)) return cleanUrl(value, origin)
  if (/href$/.test(key)) return withoutQuery(value)
  // Addresses inside longer text: clicked-element descriptions, error messages.
  return value
    .replace(/(href="[^"?#]*)[?#][^"]*"/g, '$1"')
    .replace(/(https?:\/\/[^\s"'?#)]+)[?#][^\s"')]*/g, '$1')
}

/** Cleans every address in an event, however deeply PostHog nests it. */
function cleanValue(key: string, value: unknown, origin: string): unknown {
  if (typeof value === 'string') return cleanString(key, value, origin)
  if (Array.isArray(value)) return value.map((item) => cleanValue(key, item, origin))
  if (value && Object.getPrototypeOf(value) === Object.prototype) {
    return cleanProperties(value as Record<string, unknown>, origin)
  }
  return value
}

function cleanProperties(properties: Record<string, unknown>, origin: string): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(properties)) {
    // Heatmap data is keyed by page address, so keys are cleaned too.
    const name = /^https?:\/\//.test(key) ? cleanUrl(key, origin) : key
    const cleaned = cleanValue(key, value, origin)
    out[name] = Array.isArray(out[name]) && Array.isArray(cleaned) ? [...(out[name] as unknown[]), ...cleaned] : cleaned
  }
  return out
}

const SENT_EVENTS = new Set<string>([
  '$pageview',
  '$pageleave',
  '$autocapture',
  '$rageclick',
  '$dead_click',
  '$$heatmap',
  '$web_vitals',
  '$exception',
  ...TRACKED_EVENTS,
])

interface AnalyticsEvent {
  event: string
  properties: Record<string, unknown>
  $set?: Record<string, unknown>
  $set_once?: Record<string, unknown>
}

/** Drops events from pages that are not counted and strips addresses on the rest. */
export function filterAnalyticsEvent<T extends AnalyticsEvent>(event: T | null, origin: string): T | null {
  if (!event) return null
  if (!SENT_EVENTS.has(event.event)) return null
  const pathname = event.properties.$pathname
  // A finished sign-up happens past the public pages. It is counted, and its
  // address is cleaned like any other private one.
  const counted = event.event === 'signed_up' || (typeof pathname === 'string' && isTrackedPath(pathname))
  if (!counted) return null
  return {
    ...event,
    properties: cleanProperties(event.properties, origin),
    ...(event.$set && { $set: cleanProperties(event.$set, origin) }),
    ...(event.$set_once && { $set_once: cleanProperties(event.$set_once, origin) }),
  }
}
