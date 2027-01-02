import { getDomain } from 'tldts'

/** Identify the searched community without forwarding the URL or arbitrary path data. */
export function diagnosticCommunityProperties(value: string): Record<string, string> {
  try {
    const url = new URL(value.includes('://') ? value : `https://${value}`)
    if (url.protocol !== 'https:' || url.username || url.password || url.port ||
        !getDomain(url.hostname, { allowPrivateDomains: true })) return {}

    const repository = url.hostname === 'github.com'
      ? /^\/([a-z0-9-]{1,39}\/[a-z0-9._-]{1,100})(?:\/(?:issues|discussions))?\/?$/i.exec(url.pathname)?.[1]
      : undefined
    return {
      community_host: url.hostname,
      ...(repository && { github_repository: repository.toLowerCase() }),
    }
  } catch {
    return {}
  }
}
