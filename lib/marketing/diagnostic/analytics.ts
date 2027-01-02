import { getDomain } from 'tldts'
import type { ResponseReport } from './types'

/** Use report evidence to identify a public source without forwarding a submitted link. */
export function diagnosticCommunityProperties(report: ResponseReport): Record<string, string> {
  if (!report.sampledSource || report.threadsRead === 0) return {}
  try {
    const url = new URL(report.sourceUrl)
    if (url.protocol !== 'https:' || url.username || url.password || url.port ||
        !getDomain(url.hostname, { allowPrivateDomains: true })) return {}
    if (report.supportLocation?.evidence === 'submitted') return {}

    const repository = report.sampledSource === 'github' && url.hostname === 'github.com'
      ? /^\/([a-z0-9-]+\/[a-z0-9._-]+)(?:\/(?:issues|discussions))?\/?$/i.exec(url.pathname)?.[1]
      : undefined
    return {
      community_host: url.hostname,
      ...(repository && { github_repository: repository.toLowerCase() }),
    }
  } catch {
    return {}
  }
}
