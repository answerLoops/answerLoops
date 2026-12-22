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
  if (url.origin === origin && !isTrackedPath(url.pathname)) url.pathname = '/'
  return url.toString()
}

function cleanProperties(properties: Record<string, unknown>, origin: string): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(properties).map(([key, value]) => {
      if (typeof value !== 'string') return [key, value]
      if (/pathname$/.test(key)) return [key, isTrackedPath(value) ? value : '/']
      if (/(url|referrer)$/.test(key)) return [key, cleanUrl(value, origin)]
      return [key, value]
    }),
  )
}

interface AnalyticsEvent {
  event: string
  properties: Record<string, unknown>
  $set?: Record<string, unknown>
  $set_once?: Record<string, unknown>
}

/** Drops events from pages that are not counted and strips addresses on the rest. */
export function filterAnalyticsEvent<T extends AnalyticsEvent>(event: T | null, origin: string): T | null {
  if (!event) return null
  if (event.event !== '$pageview' && event.event !== '$pageleave') return null
  const pathname = event.properties.$pathname
  if (typeof pathname !== 'string' || !isTrackedPath(pathname)) return null
  return {
    ...event,
    properties: cleanProperties(event.properties, origin),
    ...(event.$set && { $set: cleanProperties(event.$set, origin) }),
    ...(event.$set_once && { $set_once: cleanProperties(event.$set_once, origin) }),
  }
}
