import { describe, it, expect } from 'vitest'
import { cleanStoredMarkdown, cleanTitle, isMostlyText } from '@/lib/ingest/site/page-content'

describe('page content cleaning', () => {
  it('stores at most 300,000 characters and no null characters', () => {
    const cleaned = cleanStoredMarkdown(`a\u0000b${'x'.repeat(400_000)}`)
    expect(cleaned).toHaveLength(300_000)
    expect(cleaned).not.toContain('\u0000')
    expect(cleaned.startsWith('abx')).toBe(true)
  })

  it('cleans a title of direction-changing and control characters and cuts it to 300', () => {
    const cleaned = cleanTitle(`Hello‮ world\n${'t'.repeat(500)}`)
    expect(cleaned).not.toBeNull()
    expect(cleaned!.length).toBeLessThanOrEqual(300)
    expect(cleaned).not.toMatch(/[‮\n]/)
    expect(cleanTitle(undefined)).toBeNull()
    expect(cleanTitle('‮\u0000')).toBeNull()
  })

  it('tells text from a page of symbols', () => {
    expect(isMostlyText('How to reset your password in three steps')).toBe(true)
    expect(isMostlyText('日本語のページです。ここに説明があります')).toBe(true)
    expect(isMostlyText('+/+/+/==+/+/+/==+/+/+/==+/+/+/==+/+/+/==')).toBe(false)
    expect(isMostlyText('   \n  ')).toBe(false)
  })
})
