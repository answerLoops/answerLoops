import { describe, expect, it } from 'vitest'
import {
  isWidgetApiCall,
  isWidgetPageLoad,
  readFetchMetadata,
  widgetApiCallRejection,
  type FetchMetadata,
} from '@/lib/widget/fetch-metadata'

/**
 * lib/widget/fetch-metadata.ts: how the browser's Sec-Fetch-* headers decide
 * whether the widget panel page renders, and whether a widget API call is
 * accepted. Each header counts only when the browser sent it.
 */

const meta = (dest: string | null, mode: string | null = null, site: string | null = null): FetchMetadata => ({
  dest,
  mode,
  site,
})

describe('readFetchMetadata', () => {
  it('reads the three headers, lowercased and trimmed', () => {
    const headers = new Headers({ 'Sec-Fetch-Dest': ' IFrame ', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Site': 'cross-site' })
    expect(readFetchMetadata(headers)).toEqual({ dest: 'iframe', mode: 'navigate', site: 'cross-site' })
  })

  it('reports null for headers the browser did not send, or sent empty', () => {
    expect(readFetchMetadata(new Headers({ 'sec-fetch-dest': '  ' }))).toEqual({ dest: null, mode: null, site: null })
  })
})

describe('isWidgetPageLoad on a listed domain', () => {
  it('renders an iframe navigation, from any site relation', () => {
    for (const site of ['cross-site', 'same-site', 'same-origin', null]) {
      expect(isWidgetPageLoad(meta('iframe', 'navigate', site), false)).toBe(true)
    }
  })

  it('declines a top-level document', () => {
    expect(isWidgetPageLoad(meta('document', 'navigate', 'cross-site'), false)).toBe(false)
    expect(isWidgetPageLoad(meta('document', 'navigate', 'none'), false)).toBe(false)
  })

  it('declines a fetch() of the page and other destinations', () => {
    expect(isWidgetPageLoad(meta('empty', 'cors', 'cross-site'), false)).toBe(false)
    for (const dest of ['frame', 'embed', 'object', 'script', 'image']) {
      expect(isWidgetPageLoad(meta(dest, 'navigate'), false)).toBe(false)
    }
  })

  it('declines an iframe destination that was not a navigation', () => {
    expect(isWidgetPageLoad(meta('iframe', 'no-cors'), false)).toBe(false)
    expect(isWidgetPageLoad(meta(null, 'cors'), false)).toBe(false)
  })

  it('decides on the Referer check alone when the browser sends no fetch metadata', () => {
    expect(isWidgetPageLoad(meta(null), false)).toBe(true)
  })

  it('accepts a browser that sends the mode but not the destination', () => {
    expect(isWidgetPageLoad(meta(null, 'navigate', 'cross-site'), false)).toBe(true)
  })
})

describe('isWidgetPageLoad on this instance\'s own host', () => {
  it('renders the Settings preview opened as its own tab', () => {
    expect(isWidgetPageLoad(meta('document', 'navigate', 'same-origin'), true)).toBe(true)
  })

  it('renders a reloaded preview tab the browser reports with no initiating site', () => {
    expect(isWidgetPageLoad(meta('document', 'navigate', 'none'), true)).toBe(true)
  })

  it('renders the widget embedded in our own pages', () => {
    expect(isWidgetPageLoad(meta('iframe', 'navigate', 'same-origin'), true)).toBe(true)
  })

  it('still declines a fetch() of the page', () => {
    expect(isWidgetPageLoad(meta('empty', 'cors', 'same-origin'), true)).toBe(false)
  })

  it('decides on the Referer check alone when the browser sends no fetch metadata', () => {
    expect(isWidgetPageLoad(meta(null), true)).toBe(true)
  })
})

describe('isWidgetApiCall', () => {
  it('accepts the panel\'s same-origin fetch()', () => {
    expect(isWidgetApiCall(meta('empty', 'cors', 'same-origin'))).toBe(true)
    expect(isWidgetApiCall(meta('empty', 'same-origin', 'same-origin'))).toBe(true)
  })

  it('declines a call from another site or a same-site subdomain', () => {
    expect(isWidgetApiCall(meta('empty', 'cors', 'cross-site'))).toBe(false)
    expect(isWidgetApiCall(meta('empty', 'cors', 'same-site'))).toBe(false)
  })

  it('declines a call the browser reports as user-initiated', () => {
    expect(isWidgetApiCall(meta('document', 'navigate', 'none'))).toBe(false)
  })

  it('declines a same-origin request that is not a fetch()', () => {
    expect(isWidgetApiCall(meta('document', 'navigate', 'same-origin'))).toBe(false)
    expect(isWidgetApiCall(meta('empty', 'no-cors', 'same-origin'))).toBe(false)
  })

  it('accepts a request with no fetch metadata, as before', () => {
    expect(isWidgetApiCall(meta(null))).toBe(true)
  })
})

describe('widgetApiCallRejection', () => {
  const request = (headers: Record<string, string>) =>
    new Request('https://app.test/api/widget/chat', { method: 'POST', headers, body: '{}' })

  it('returns a 403 for a cross-site call', () => {
    const res = widgetApiCallRejection(request({ 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty' }))
    expect(res?.status).toBe(403)
  })

  it('returns null for the panel\'s own call and for a call with no fetch metadata', () => {
    expect(widgetApiCallRejection(request({ 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty' }))).toBeNull()
    expect(widgetApiCallRejection(request({}))).toBeNull()
  })
})
