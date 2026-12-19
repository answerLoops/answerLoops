// Images in ticket Markdown are only shown inline when they come from GitHub's
// own image hosts, which is where pictures pasted into GitHub issues and
// comments live. Any other image is shown as a text label naming its host, so
// the browser never loads it.
const TRUSTED_IMAGE_HOSTS = new Set(['github.com'])
const TRUSTED_IMAGE_HOST_SUFFIXES = ['.githubusercontent.com']

export function isTrustedImageUrl(value: string | undefined): value is string {
  if (!value) return false

  let url: URL
  try {
    url = new URL(value)
  } catch {
    return false
  }

  if (url.protocol !== 'https:') return false
  if (url.username || url.password) return false
  if (url.port && url.port !== '443') return false

  const host = url.hostname.toLowerCase()
  return (
    TRUSTED_IMAGE_HOSTS.has(host) ||
    TRUSTED_IMAGE_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))
  )
}
