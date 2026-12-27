// A visitor's choice to switch website analytics off. Remembered in a first-party
// cookie so it holds on both the website and the app subdomain.

export const OPT_OUT_COOKIE = 'al_analytics_off'
const ONE_YEAR_SECONDS = 60 * 60 * 24 * 365

export function hasOptedOut(cookies: string): boolean {
  return cookies.split(';').some((c) => c.trim() === `${OPT_OUT_COOKIE}=1`)
}

/** A cookie string shared by the website and the app subdomain. An empty value clears it. */
export function sharedCookie(name: string, value: string, maxAge: number, hostname: string, secure: boolean): string {
  const parent = hostname.replace(/^app\./, '')
  const shareable = parent.includes('.') && !/^[\d.]+$/.test(parent)
  return [
    `${name}=${value}`,
    'Path=/',
    `Max-Age=${value ? maxAge : 0}`,
    'SameSite=Lax',
    ...(shareable ? [`Domain=${parent}`] : []),
    ...(secure ? ['Secure'] : []),
  ].join('; ')
}

/** The cookie string that records or clears the choice on this host. */
export function optOutCookie(optedOut: boolean, hostname: string, secure: boolean): string {
  return sharedCookie(OPT_OUT_COOKIE, optedOut ? '1' : '', ONE_YEAR_SECONDS, hostname, secure)
}

/** True when the browser itself asks not to be tracked. */
export function browserDeclines(nav: { doNotTrack?: string | null; globalPrivacyControl?: boolean }): boolean {
  return nav.globalPrivacyControl === true || nav.doNotTrack === '1'
}
