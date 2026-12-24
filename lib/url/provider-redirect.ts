/**
 * Hosts the browser may be sent to after the app's own API returns a
 * connect, install or billing address. Each list matches what the matching
 * route builds.
 */
export const PROVIDER_HOSTS = {
  github: ['github.com'],
  slack: ['slack.com'],
  discord: ['discord.com'],
} as const

/**
 * True when `value` is an https address. When `hosts` is given, the address
 * must also be on one of those hosts exactly.
 */
export function isAllowedRedirect(value: unknown, hosts?: readonly string[]): value is string {
  if (typeof value !== 'string' || !value) return false
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return false
  }
  if (url.protocol !== 'https:') return false
  if (url.username || url.password) return false
  return hosts ? hosts.includes(url.hostname) : true
}

/**
 * Sends the browser to `value` when it passes `isAllowedRedirect`.
 * Returns false, and leaves the page where it is, when it does not.
 */
export function redirectToProvider(value: unknown, hosts?: readonly string[]): boolean {
  if (!isAllowedRedirect(value, hosts)) return false
  window.location.assign(value)
  return true
}
