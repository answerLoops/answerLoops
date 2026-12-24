import { marketingSiteEnabled } from '@/lib/site'

export function diagnosticServiceConfig() {
  const token=process.env.COMMUNITY_DIAGNOSTIC_SERVICE_TOKEN?.trim()
  try {
    const url=new URL(process.env.COMMUNITY_DIAGNOSTIC_SERVICE_URL ?? '')
    const loopback=process.env.NODE_ENV!=='production' && url.protocol==='http:' && ['localhost','127.0.0.1','[::1]'].includes(url.hostname)
    if (!token || token.length<32 || (url.protocol!=='https:'&&!loopback) || url.username || url.password || url.search || url.hash || url.pathname!=='/') return null
    return {origin:url.origin,token}
  } catch {return null}
}
export function communityDiagnosticEnabled() {
  return marketingSiteEnabled() && process.env.COMMUNITY_DIAGNOSTIC_ENABLED==='true' && Boolean(diagnosticServiceConfig())
}
export function diagnosticLeadEnabled() {
  return communityDiagnosticEnabled() && process.env.COMMUNITY_DIAGNOSTIC_FOLLOWUP_ENABLED==='true'
}
