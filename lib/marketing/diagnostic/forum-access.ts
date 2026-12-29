import { getDomain } from 'tldts'
import { safeFetch } from '@/lib/http/safe-fetch'
import { removeElementBlocks, replaceTags } from '@/lib/html/strip-tags'
import type { DiagnosticReportPlatform, ReportForumAccess, ResponseReport } from './types'

const MAX_BYTES = 384 * 1024
const FORUM_ROOT = /^\/(?:[\w-]+\/?){0,2}$/
const FORUM_LABEL = /\b(?:community|support|help|discussion)\s+forums?\b/i
const FORUM_HOST = /^(?:community|discourse|discuss|forum|forums)\./i

function publicLink(value: string, base?: URL): URL | undefined {
  try {
    const url = new URL(value, base)
    if (url.protocol !== 'https:' || url.username || url.password || url.port || !getDomain(url.hostname, { allowPrivateDomains: true })) return
    url.search = ''
    url.hash = ''
    return url
  } catch { return }
}

function forumRoot(url: URL) {
  if (!FORUM_ROOT.test(url.pathname) || /(?:^|\.)(?:github\.com|discord\.com|discord\.gg|slack\.com|telegram\.me|t\.me)$/i.test(url.hostname)) return
  const root = new URL(url)
  root.pathname = root.pathname.replace(/\/latest\/?$/, '/').replace(/\/+$/, '') + '/'
  return root
}

async function linkedForum(page: URL, signal: AbortSignal) {
  const response = await safeFetch(page, { publicOnly: true, signal, maxBytes: MAX_BYTES, headers: { Accept: 'text/html' } })
  if (!response.ok || !response.headers.get('content-type')?.includes('text/html')) return
  const final = publicLink(response.url || page.href)
  if (!final || final.hostname.replace(/^www\./i, '') !== page.hostname.replace(/^www\./i, '')) return
  const html = ['script', 'style', 'header', 'footer'].reduce(removeElementBlocks, await response.text())
  for (const anchor of html.matchAll(/<a\b([^>]{0,2048})>([\s\S]{0,512}?)<\/a\s*>/gi)) {
    const href = /(?:^|\s)href\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(anchor[1])
    const url = href && publicLink((href[1] ?? href[2]).replace(/&amp;/gi, '&'), final)
    if (!url) continue
    const label = replaceTags(anchor[2], ' ').replace(/&nbsp;/gi, ' ').replace(/\s+/g, ' ').trim()
    if (FORUM_LABEL.test(label) || /^forums?$/i.test(label) && FORUM_HOST.test(url.hostname)) {
      const forum = forumRoot(url)
      if (forum) return forum
    }
  }
}

async function blockedForum(forum: URL, signal: AbortSignal): Promise<boolean | undefined> {
  const endpoint = new URL('latest.json', forum)
  const response = await safeFetch(endpoint, { publicOnly: true, signal, maxBytes: MAX_BYTES, headers: { Accept: 'application/json' } })
  const final = publicLink(response.url || endpoint.href)
  if (!final || final.origin !== endpoint.origin) return
  if (response.status === 401 || response.status === 403 || response.headers.get('cf-mitigated') === 'challenge') return true
  if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) return
  const body = await response.json() as { topic_list?: { topics?: unknown } } | null
  if (Array.isArray(body?.topic_list?.topics)) return false
}

export async function resolveReportForumAccess(report: ResponseReport, platform: DiagnosticReportPlatform, signal = new AbortController().signal): Promise<ReportForumAccess | undefined> {
  const direct = platform === 'discourse'
  if (direct ? report.windowsRead > 0 : report.sampledSource === 'discourse' || report.supportLocation?.evidence !== 'official') return
  const source = publicLink(direct ? report.sourceUrl : report.supportLocation?.sourceUrl ?? '')
  if (!source) return
  const forum = direct ? forumRoot(source) : await linkedForum(source, signal).catch(() => undefined)
  if (!forum) return
  const blocked = await blockedForum(forum, signal).catch(() => undefined)
  return { url: forum.href, state: blocked ? 'blocked' : 'unavailable' }
}
