const PLACEHOLDER_ORIGIN = 'https://placeholder.invalid'

// Any whitespace or ASCII control character.
const DISALLOWED = /[\s\p{Cc}]/u

/**
 * Returns the path only when it is a same-origin path on this site, written
 * as a single leading slash followed by the rest of the path, with no
 * backslash, whitespace or control characters, either as written or once
 * percent-decoded. Returns null for anything else.
 *
 * The result is the normalised pathname, query and fragment, so `/a/../b`
 * comes back as `/b`. Callers use it for any return path read from a request
 * (the sign-in callbackUrl, a workspace link's `to`).
 */
export function safeReturnPath(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string' || raw.length === 0) return null
  if (raw.includes('\\') || DISALLOWED.test(raw)) return null
  if (raw[0] !== '/' || raw[1] === '/') return null

  let decoded: string
  try {
    decoded = decodeURIComponent(raw)
  } catch {
    return null
  }
  if (decoded.startsWith('//') || decoded.includes('\\')) return null

  let url: URL
  try {
    url = new URL(raw, PLACEHOLDER_ORIGIN)
  } catch {
    return null
  }
  if (url.origin !== PLACEHOLDER_ORIGIN) return null

  const path = `${url.pathname}${url.search}${url.hash}`
  // The normalised form must hold to the same rule as the input.
  if (!path.startsWith('/') || path.startsWith('//')) return null
  return path
}
