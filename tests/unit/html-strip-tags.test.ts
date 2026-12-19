import { describe, expect, it } from 'vitest'
import { removeElementBlocks, replaceTags } from '@/lib/html/strip-tags'
import { htmlToText } from '@/lib/email/inbound'

// The regular expressions these helpers replaced, kept here only as the
// reference the scanners must match.
const referenceBlocks = (html: string, tag: 'style' | 'script') =>
  html.replace(tag === 'style' ? /<style[\s\S]*?<\/style>/gi : /<script[\s\S]*?<\/script>/gi, '')
const referenceTags = (html: string, replacement: string) => html.replace(/<[^>]+>/g, replacement)
function referenceHtmlToText(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|li|h[1-6]|blockquote)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

// Deterministic generator over the pieces the rules look for, so the cases
// reach every branch: unclosed tags, "<>", nested "<", mixed letter case.
function generated(count: number, parts: string[]): string[] {
  let seed = 424242
  const rand = (n: number) => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff
    return seed % n
  }
  const out: string[] = []
  for (let i = 0; i < count; i++) {
    const len = rand(12)
    let s = ''
    for (let j = 0; j < len; j++) s += parts[rand(parts.length)]
    out.push(s)
  }
  return out
}

const PARTS = [
  '<', '>', '<>', 'a', ' ', '\n', '<style', '<STYLE x>', '</style>', '</Style>', '<script', '</SCRIPT>',
  '</script>', '<br/>', '<BR >', '</p>', '</h2>', '<div>', '&amp;', '&nbsp;', 'İ', 'ſ', 'K',
]

describe('removeElementBlocks', () => {
  it('removes style and script blocks in any letter case', () => {
    expect(removeElementBlocks('a<STYLE>x{}</Style>b', 'style')).toBe('ab')
    expect(removeElementBlocks('a<script src=x></script>b<script>c</script>d', 'script')).toBe('abd')
  })

  it('keeps an opening tag that is never closed, and everything after it', () => {
    expect(removeElementBlocks('a<style>b', 'style')).toBe('a<style>b')
    expect(removeElementBlocks('a<style>b</style>c<style>d', 'style')).toBe('ac<style>d')
  })

  it('keeps indexes aligned when the text holds characters that change length when lower-cased', () => {
    expect(removeElementBlocks('İİ<style>x</style>İ', 'style')).toBe('İİİ')
  })

  it('matches the previous regular expression on generated input', () => {
    for (const s of generated(5000, PARTS)) {
      expect(removeElementBlocks(s, 'style'), JSON.stringify(s)).toBe(referenceBlocks(s, 'style'))
      expect(removeElementBlocks(s, 'script'), JSON.stringify(s)).toBe(referenceBlocks(s, 'script'))
    }
  })

  it('handles 2 MB of unclosed openings', () => {
    const html = '<style'.repeat(350_000)
    expect(removeElementBlocks(html, 'style')).toBe(html)
  })
})

describe('replaceTags', () => {
  it('replaces tags and keeps a "<" that has no ">" after it', () => {
    expect(replaceTags('<p>Hi</p> a < b', '')).toBe('Hi a < b')
    expect(replaceTags('x<a<b>y', ' ')).toBe('x y')
    expect(replaceTags('<>a<>', '')).toBe('<>a<>')
  })

  it('matches the previous regular expression on generated input', () => {
    for (const s of generated(5000, PARTS)) {
      expect(replaceTags(s, ''), JSON.stringify(s)).toBe(referenceTags(s, ''))
      expect(replaceTags(s, ' '), JSON.stringify(s)).toBe(referenceTags(s, ' '))
    }
  })

  it('handles 2 MB of "<" with no ">"', () => {
    const html = '<'.repeat(2_000_000)
    expect(replaceTags(html, '')).toBe(html)
  })

  it('handles 2 MB of "<>" pairs', () => {
    const html = '<>'.repeat(1_000_000)
    expect(replaceTags(html, '')).toBe(html)
  })
})

describe('htmlToText', () => {
  it('matches the previous behaviour on generated input', () => {
    for (const s of generated(5000, PARTS)) {
      expect(htmlToText(s), JSON.stringify(s)).toBe(referenceHtmlToText(s))
    }
  })

  it('handles a 2 MB body built to be slow to strip', () => {
    expect(htmlToText('<'.repeat(2_000_000))).toBe('<'.repeat(2_000_000))
    expect(htmlToText('<script'.repeat(280_000) + 'end')).toBe('<script'.repeat(280_000) + 'end')
  })
})
