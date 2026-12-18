import { domainToASCII } from 'node:url'
import { parseImportUrl } from '@/lib/ingest/url-validation'

export const MAX_URL_CHARS = 2_048

export function canonicalHost(host: string): string {
  return domainToASCII(host).toLowerCase().replace(/\.$/, '')
}

export function sameSiteHost(a: string, b: string): boolean {
  const host = canonicalHost(a).replace(/^www\./, '')
  return host !== '' && host === canonicalHost(b).replace(/^www\./, '')
}

const ambiguousPath = /%(?:2f|5c|00)|\\/i

export function normalizePathPrefix(pathname: string): string | null {
  if (!pathname.startsWith('/') || ambiguousPath.test(pathname) || /[?#]/.test(pathname)) return null
  const path = new URL(`https://example.invalid${pathname}`).pathname
  return path.replace(/\/+$/, '') || '/'
}

export function inScope(raw: string, site: { host: string; pathPrefix: string }): boolean {
  try {
    if (raw.length > MAX_URL_CHARS || raw.split(/[?#]/, 1)[0].includes('\\')) return false
    const { url, host } = parseImportUrl(raw)
    if (!sameSiteHost(host, site.host) || ambiguousPath.test(url.pathname)) return false
    return site.pathPrefix === '/' ||
      url.pathname === site.pathPrefix || url.pathname.startsWith(`${site.pathPrefix}/`)
  } catch {
    return false
  }
}

export const DEFAULT_EXCLUDED_SEGMENTS = new Set([
  'forum', 'forums', 'community', 'discuss', 'discussions', 'comments', 'questions',
  'users', 'u', 'profile', 'members', 'tag', 'tags', 'category', 'categories',
  'author', 'archive', 'search', 'print', 'feed',
])

export function isExcludedPath(pathBelowPrefix: string): boolean {
  const segments = pathBelowPrefix.toLowerCase().split('/')
  return segments.some((segment, i) =>
    DEFAULT_EXCLUDED_SEGMENTS.has(segment) || (segment === 'page' && /^\d+$/.test(segments[i + 1] ?? '')),
  )
}

export const NON_HTML_EXTENSIONS = [
  '.pdf', '.zip', '.gz', '.docx', '.xlsx', '.pptx', '.png', '.jpg', '.jpeg',
  '.gif', '.svg', '.webp', '.mp4', '.mov', '.mp3',
]

export function hasNonHtmlExtension(pathname: string): boolean {
  const path = pathname.toLowerCase().replace(/\/+$/, '')
  return NON_HTML_EXTENSIONS.some((extension) => path.endsWith(extension))
}

export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// Explicit ISO 639-1 codes avoid treating arbitrary two-letter path segments as
// language tags. A candidate still needs an actual counterpart in the URL set.
const languages = new Set((
  'aa ab ae af ak am an ar as av ay az ba be bg bh bi bm bn bo br bs ca ce ch co cr cs cu cv cy ' +
  'da de dv dz ee el en eo es et eu fa ff fi fj fo fr fy ga gd gl gn gu gv ha he hi ho hr ht hu ' +
  'hy hz ia id ie ig ii ik io is it iu ja jv ka kg ki kj kk kl km kn ko kr ks ku kv kw ky la lb ' +
  'lg li ln lo lt lu lv mg mh mi mk ml mn mr ms mt my na nb nd ne ng nl nn no nr nv ny oc oj om ' +
  'or os pa pi pl ps pt qu rm rn ro ru rw sa sc sd se sg si sk sl sm sn so sq sr ss st su sv sw ' +
  'ta te tg th ti tk tl tn to tr ts tt tw ty ug uk ur uz ve vi vo wa wo xh yi yo za zh zu'
).split(' '))
const prerelease = new Set(['next', 'canary', 'unreleased'])
const current = new Set(['latest', 'current'])
const versionPattern = /^v?(\d+(?:\.\d+)*)$/i
// A segment such as `v2` or `1.4` names a release. A bare number (an article id,
// a lesson number, a year) only counts as one when a matching page confirms it.
const explicitVersionPattern = /^(?:v\d+(?:\.\d+)*|\d+(?:\.\d+)+)$/i

function isLocale(segment: string): boolean {
  const parts = segment.toLowerCase().split('-')
  if (!languages.has(parts[0])) return false
  if (parts.length === 1) return true
  try {
    return Intl.getCanonicalLocales(segment).length === 1
  } catch {
    return false
  }
}

function compareVersions(left: string[], right: string[]): number {
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const a = left[i] ?? '0'
    const b = right[i] ?? '0'
    if (a.length !== b.length) return a.length - b.length
    if (a !== b) return a > b ? 1 : -1
  }
  return 0
}

/** Compare counterparts within the same host and below an explicitly entered prefix. */
export function dropMirrors(urls: string[], pathPrefix = '/'): { kept: string[]; skipped: string[] } {
  const prefix = pathPrefix === '/' ? '' : pathPrefix
  type Candidate = { raw: string; key: string; below: string[] }
  const candidates: Candidate[] = []
  const skipped = new Set<string>()
  for (const raw of urls) {
    try {
      const { host, url } = parseImportUrl(raw)
      if (raw.length > MAX_URL_CHARS || (prefix && url.pathname !== prefix && !url.pathname.startsWith(`${prefix}/`))) {
        skipped.add(raw)
        continue
      }
      const scope = canonicalHost(host).replace(/^www\./, '')
      const below = url.pathname.slice(prefix.length).split('/').filter(Boolean)
      candidates.push({ raw, key: scope, below })
    } catch {
      skipped.add(raw)
    }
  }

  const keyFor = (host: string, parts: string[]) => `${host}/${parts.join('/')}`
  const keys = new Set(candidates.map(({ key, below }) => keyFor(key, below)))
  const groups = new Map<string, { candidate: Candidate; version: string[]; explicit: boolean }[]>()
  const liveVersions = new Set<string>()
  const previews: { candidate: Candidate; unprefixed: string }[] = []
  for (const candidate of candidates) {
    const { raw, key, below } = candidate
    const previewAt = below.findIndex((part) => prerelease.has(part.toLowerCase()))
    if (previewAt !== -1) {
      previews.push({ candidate, unprefixed: keyFor(key, below.filter((_part, i) => i !== previewAt)) })
      continue
    }
    if (below.length > 0 && isLocale(below[0]) && keys.has(keyFor(key, below.slice(1)))) {
      skipped.add(raw)
      continue
    }
    const position = below.findIndex((part) => versionPattern.test(part) || current.has(part.toLowerCase()))
    if (position === -1) continue
    const unversioned = keyFor(key, below.filter((_part, i) => i !== position))
    if (current.has(below[position].toLowerCase())) {
      liveVersions.add(unversioned)
      continue
    }
    const version = versionPattern.exec(below[position])![1].split('.').map((part) => part.replace(/^0+(?=\d)/, ''))
    const group = groups.get(unversioned) ?? []
    group.push({ candidate, version, explicit: explicitVersionPattern.test(below[position]) })
    groups.set(unversioned, group)
  }

  // A preview build is a mirror only when the same page exists without it.
  for (const { candidate, unprefixed } of previews) {
    if (keys.has(unprefixed) || groups.has(unprefixed) || liveVersions.has(unprefixed)) skipped.add(candidate.raw)
  }

  for (const [key, group] of groups) {
    if (keys.has(key) || liveVersions.has(key)) {
      for (const { candidate } of group) skipped.add(candidate.raw)
      continue
    }
    // Bare numbers are never ranked against each other; only explicit releases are.
    const explicit = group.filter((row) => row.explicit)
    if (explicit.length === 0) continue
    const highest = explicit.reduce((best, row) => compareVersions(row.version, best.version) > 0 ? row : best)
    for (const row of group) {
      if (compareVersions(row.version, highest.version) < 0) skipped.add(row.candidate.raw)
    }
  }
  return { kept: urls.filter((raw) => !skipped.has(raw)), skipped: urls.filter((raw) => skipped.has(raw)) }
}
