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

  it('sends only the listed events', () => {
    for (const event of ['$autocapture', '$$heatmap', '$web_vitals', 'start_trial_clicked']) {
      expect(filterAnalyticsEvent({ ...view('/'), event }, origin)).not.toBeNull()
    }
    expect(filterAnalyticsEvent({ ...view('/'), event: '$identify' }, origin)).toBeNull()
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

  it('cleans addresses nested in clicks, heatmaps and errors', () => {
    const out = filterAnalyticsEvent(
      view('/', {
        $elements: [{ attr__href: '/invite/abc?token=SECRET', tag_name: 'a' }],
        $elements_chain: 'a:attr__href="/login?token=SECRET"',
        $heatmap_data: { [`${origin}/?token=SECRET`]: [{ x: 1 }] },
        $web_vitals_LCP_event: { $current_url: `${origin}/?token=SECRET`, value: 5 },
        $exception_list: [{ value: `failed ${origin}/api/x?token=SECRET now` }],
      }),
      origin,
    )
    expect(JSON.stringify(out)).not.toContain('SECRET')
    expect(out?.properties.$heatmap_data).toEqual({ [`${origin}/`]: [{ x: 1 }] })
  })

  it('keeps script file names so errors stay readable', () => {
    const file = `${origin}/_next/static/chunks/app.js`
    const out = filterAnalyticsEvent(view('/', { $exception_list: [{ filename: file }] }), origin)
    expect(out?.properties.$exception_list).toEqual([{ filename: file }])
  })
})
