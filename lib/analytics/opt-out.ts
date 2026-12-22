// A visitor's choice to switch website analytics off. Remembered in a first-party
// cookie so it holds on both the website and the app subdomain.

export const OPT_OUT_COOKIE = 'al_analytics_off'
const ONE_YEAR_SECONDS = 60 * 60 * 24 * 365

export function hasOptedOut(cookies: string): boolean {
  return cookies.split(';').some((c) => c.trim() === `${OPT_OUT_COOKIE}=1`)
}

/** The cookie string that records or clears the choice on this host. */
export function optOutCookie(optedOut: boolean, hostname: string, secure: boolean): string {
  const parent = hostname.replace(/^app\./, '')
  const shareable = parent.includes('.') && !/^[\d.]+$/.test(parent)
  return [
    `${OPT_OUT_COOKIE}=${optedOut ? '1' : ''}`,
    'Path=/',
    `Max-Age=${optedOut ? ONE_YEAR_SECONDS : 0}`,
    'SameSite=Lax',
    ...(shareable ? [`Domain=${parent}`] : []),
    ...(secure ? ['Secure'] : []),
  ].join('; ')
}

/** True when the browser itself asks not to be tracked. */
export function browserDeclines(nav: { doNotTrack?: string | null; globalPrivacyControl?: boolean }): boolean {
  return nav.globalPrivacyControl === true || nav.doNotTrack === '1'
}
