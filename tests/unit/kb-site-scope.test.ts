import { describe, expect, it } from 'vitest'
import {
  canonicalHost,
  dropMirrors,
  escapeRegExp,
  hasNonHtmlExtension,
  inScope,
  isExcludedPath,
  MAX_URL_CHARS,
  normalizePathPrefix,
} from '@/lib/ingest/site/scope'

const docs = { host: 'docs.example.org', pathPrefix: '/docs' }
const addresses = (paths: string[]) => paths.map((path) => `https://docs.example.org${path}`)

describe('website import page scope', () => {
  it('keeps only pages on the site address, allowing one www alias', () => {
    expect(canonicalHost('WWW.BÜCHER.EXAMPLE.ORG.')).toBe('www.xn--bcher-kva.example.org')
    for (const url of [
      'https://DOCS.EXAMPLE.ORG./docs',
      'https://www.docs.example.org/docs',
      'http://docs.example.org/docs',
      'https://docs.example.org/docs?sort=recent#one',
    ]) expect(inScope(url, docs), url).toBe(true)
    expect(inScope('https://docs.example.org/docs', { ...docs, host: 'www.docs.example.org' })).toBe(true)
    expect(inScope('https://bücher.example.org/docs', {
      ...docs, host: 'xn--bcher-kva.example.org',
    })).toBe(true)
    for (const url of [
      'https://docs.example.org.other.example.org/docs',
      'https://other.example.org/docs.example.org/docs',
      'https://support.example.org/docs',
      'https://www.www.docs.example.org/docs',
      'https://guest@docs.example.org/docs',
    ]) expect(inScope(url, docs), url).toBe(false)
    expect(inScope('https://bar.github.io/docs', { ...docs, host: 'foo.github.io' })).toBe(false)
  })

  it('keeps only pages under the entered path', () => {
    for (const path of ['/docs', '/docs/a']) {
      expect(inScope(`https://docs.example.org${path}`, docs), path).toBe(true)
    }
    for (const path of [
      '/docsearch', '/Docs/a', '/docs/../admin', '/docs/%2e%2e/admin', '/docs/..%2Fadmin',
      '/docs%5cadmin', '/docs/a%00b', '/docs\\admin',
    ]) expect(inScope(`https://docs.example.org${path}`, docs), path).toBe(false)
    expect(normalizePathPrefix('/docs/')).toBe('/docs')
    expect(normalizePathPrefix('/')).toBe('/')
    for (const path of ['/a%2Fb', '/a%5Cb', '/a%00b']) expect(normalizePathPrefix(path)).toBeNull()
  })

  it('skips matching subsections and media while allowing the entered section', () => {
    const path = '/docs/community/example'
    expect(isExcludedPath(path.slice('/docs'.length))).toBe(true)
    expect(isExcludedPath(path.slice('/docs/community'.length))).toBe(false)
    expect(isExcludedPath('/blog/page/3')).toBe(true)
    expect(isExcludedPath('/blog/page/happy')).toBe(false)
    expect(isExcludedPath('/user-guide')).toBe(false)
    expect(hasNonHtmlExtension('/guide.PDF')).toBe(true)
    expect(hasNonHtmlExtension('/guide.pdf/index.html')).toBe(false)
    expect(MAX_URL_CHARS).toBe(2_048)
  })

  it('uses entered paths literally when matching a discovery prefix', () => {
    for (const path of ['/a.*', '/a+(b)', '/$x', '/a[0]|b?']) {
      const match = new RegExp(`^${escapeRegExp(path)}(?:/|$)`)
      expect(match.test(path)).toBe(true)
      expect(match.test(`${path}/subpage`)).toBe(true)
      expect(match.test(`${path}more`)).toBe(false)
    }
  })
})

describe('website import mirror selection', () => {
  it('retains real sections and locales unless an equivalent page is present', () => {
    const kept = addresses(['/ai/overview', '/go/x', '/x', '/fr/only', '/docs/x', '/start'])
    const skipped = addresses(['/id/x', '/docs/next/x', '/canary/start', '/unreleased/start'])
    const result = dropMirrors([...skipped, ...kept])
    expect(new Set(result.kept)).toEqual(new Set(kept))
    expect(new Set(result.skipped)).toEqual(new Set(skipped))
  })

  it('keeps the latest equivalent release and preserves unique versioned pages', () => {
    const kept = addresses(['/docs/v10.2/x', '/docs/v2/only', '/guides/x', '/reference/latest/x'])
    const skipped = addresses(['/docs/v2/x', '/docs/v9.1/x', '/guides/1.0/x', '/reference/3/x'])
    const result = dropMirrors([...skipped, ...kept])
    expect(new Set(result.kept)).toEqual(new Set(kept))
    expect(new Set(result.skipped)).toEqual(new Set(skipped))
  })

  it('keeps distinct pages whose path has a number in it', () => {
    const urls = addresses([
      '/articles/101', '/articles/102', '/articles/103',
      '/lessons/1', '/lessons/2', '/lessons/3',
      '/blog/2023/launch', '/blog/2024/launch',
    ])
    const result = dropMirrors(urls)
    expect(result.kept).toEqual(urls)
    expect(result.skipped).toEqual([])
  })

  it('keeps a preview section that has no stable counterpart', () => {
    const urls = addresses(['/guide/next', '/guide/next/steps', '/guide/intro'])
    expect(dropMirrors(urls).kept).toEqual(urls)
    const withCounterpart = addresses(['/guide/next/steps', '/guide/steps'])
    expect(dropMirrors(withCounterpart).skipped).toEqual(addresses(['/guide/next/steps']))
  })
})
