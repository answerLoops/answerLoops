/**
 * True when `value` is an absolute http or https address, the only kinds a
 * page should put in a link or image source it got from outside content.
 */
export function isSafeExternalUrl(value: string | null | undefined): value is string {
  if (!value) return false
  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}
