/**
 * Fetch metadata checks for the embeddable chat widget.
 *
 * Browsers describe every request they make with `Sec-Fetch-*` headers: what
 * the response is for (`Sec-Fetch-Dest`), how it was requested
 * (`Sec-Fetch-Mode`), and how the requesting page relates to us
 * (`Sec-Fetch-Site`). The browser sets them itself and page script cannot
 * change them.
 *
 * The widget is used in exactly two ways, and these checks describe them:
 *
 * - The panel page (`/widget/<token>`) loads inside an iframe that
 *   public/widget.js creates on the embedding page. On a listed domain it
 *   renders only as an iframe navigation. On this instance's own host it may
 *   also open as its own tab, which is how the owner previews it from
 *   Settings.
 * - The panel then calls the widget API (`/api/widget/chat`, `lead`,
 *   `lead-signal`, `flag`) with fetch() from inside that iframe, which is a
 *   same-origin request to us.
 *
 * Each header is checked only when the browser sent it. Browsers released
 * before fetch metadata (Safari before 16.4, for example), and pages served
 * over plain HTTP from a non-local address, send none, and the widget then
 * relies on the Referer check in lib/widget/origin.ts and the render token in
 * lib/widget/render-token.ts alone, exactly as before these checks existed.
 */

export interface FetchMetadata {
  dest: string | null
  mode: string | null
  site: string | null
}

/** Any object with a case-insensitive `get`, such as Headers or the result of next/headers. */
interface HeaderReader {
  get(name: string): string | null
}

function readValue(headers: HeaderReader, name: string): string | null {
  const value = headers.get(name)?.trim().toLowerCase()
  return value ? value : null
}

/** The request's `Sec-Fetch-*` values, lowercased; null for any the browser did not send. */
export function readFetchMetadata(headers: HeaderReader): FetchMetadata {
  return {
    dest: readValue(headers, 'sec-fetch-dest'),
    mode: readValue(headers, 'sec-fetch-mode'),
    site: readValue(headers, 'sec-fetch-site'),
  }
}

/**
 * Whether a panel page request that already passed the allowed-domains check
 * was made the way the widget is shown.
 *
 * `viaOwnHost` is true when the page was allowed because the embedding page is
 * on this instance's own host (see isEmbedAllowed in lib/widget/origin.ts).
 *
 * - On a listed domain the page must be an iframe navigation: `Sec-Fetch-Dest`
 *   is `iframe` and `Sec-Fetch-Mode` is `navigate`.
 * - On this instance's own host it may also be a top-level `document`, so the
 *   Settings preview link opened as its own tab keeps working, and our own
 *   pages that embed the site widget keep working as iframes.
 *
 * `Sec-Fetch-Site` is not used here. A page typed into the address bar or
 * opened from a bookmark is a top-level `document`, which the destination
 * check already declines on a listed domain. Navigations the browser starts on
 * its own, such as a reload, history navigation or restored tab, can be
 * reported as `none` even for a real embed or the owner's preview tab, so that
 * value would decline real visitors without telling the two cases apart.
 */
export function isWidgetPageLoad(meta: FetchMetadata, viaOwnHost: boolean): boolean {
  if (meta.mode !== null && meta.mode !== 'navigate') return false
  if (meta.dest === null) return true
  if (meta.dest === 'iframe') return true
  return viaOwnHost && meta.dest === 'document'
}

/**
 * Whether a widget API request was made the way the widget panel makes it: a
 * fetch() from the panel page, which is same-origin to the API.
 *
 * `Sec-Fetch-Site` must be `same-origin`, `Sec-Fetch-Mode` must be `cors` or
 * `same-origin`, and `Sec-Fetch-Dest` must be `empty` (the value for fetch()).
 */
export function isWidgetApiCall(meta: FetchMetadata): boolean {
  if (meta.site !== null && meta.site !== 'same-origin') return false
  if (meta.mode !== null && meta.mode !== 'cors' && meta.mode !== 'same-origin') return false
  if (meta.dest !== null && meta.dest !== 'empty') return false
  return true
}

/**
 * The response for a widget API request that was not made by the widget
 * panel, or null when it was. Called before the body is read.
 */
export function widgetApiCallRejection(request: Request): Response | null {
  return isWidgetApiCall(readFetchMetadata(request.headers)) ? null : new Response('Forbidden', { status: 403 })
}
