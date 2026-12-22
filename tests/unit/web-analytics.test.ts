import { describe, it, expect } from 'vitest'
import { filterAnalyticsEvent, isTrackedPath } from '@/lib/analytics/web'

const origin = 'https://answerloops.com'
const view = (pathname: string, properties: Record<string, unknown> = {}) => ({
  event: '$pageview',
  properties: { $pathname: pathname, ...properties } as Record<string, unknown>,
})

describe('website analytics filter', () => {
  it.each(['/', '/pricing', '/blog/a-post', '/docs/quickstart-cloud', '/login', '/start-trial'])('counts %s', (path) => {
    expect(isTrackedPath(path)).toBe(true)
  })

  it.each(['/dashboard', '/tickets/12', '/widget/abc', '/unsubscribe', '/unsubscribe/confirm', '/invite/abc', '/pricingx'])(
    'does not count %s',
    (path) => {
      expect(isTrackedPath(path)).toBe(false)
      expect(filterAnalyticsEvent(view(path), origin)).toBeNull()
    },
  )

  it('sends only page views and page leaves', () => {
    expect(filterAnalyticsEvent({ ...view('/'), event: '$autocapture' }, origin)).toBeNull()
    expect(filterAnalyticsEvent({ ...view('/'), event: '$pageleave' }, origin)).not.toBeNull()
  })

  it('keeps campaign parameters and removes the rest', () => {
    const out = filterAnalyticsEvent(
      view('/pricing', { $current_url: `${origin}/pricing?utm_source=github&token=secret#x` }),
      origin,
    )
    expect(out?.properties.$current_url).toBe(`${origin}/pricing?utm_source=github`)
  })

  it('hides private pages named as the previous page or referrer', () => {
    const out = filterAnalyticsEvent(
      {
        ...view('/', { $prev_pageview_pathname: '/tickets/12', $referrer: `${origin}/tickets/12` }),
        $set_once: { $initial_current_url: `${origin}/invite/abc` },
      },
      origin,
    )
    expect(out?.properties.$prev_pageview_pathname).toBe('/')
    expect(out?.properties.$referrer).toBe(`${origin}/`)
    expect(out?.$set_once?.$initial_current_url).toBe(`${origin}/`)
  })

  it('leaves outside referrers and the direct marker readable', () => {
    const out = filterAnalyticsEvent(view('/', { $referrer: '$direct', $session_entry_referrer: 'https://news.example.com/item?id=1' }), origin)
    expect(out?.properties.$referrer).toBe('$direct')
    expect(out?.properties.$session_entry_referrer).toBe('https://news.example.com/item')
  })
})
