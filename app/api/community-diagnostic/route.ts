import { proxyDiagnostic } from '@/lib/marketing/diagnostic/proxy'
export const runtime='nodejs'
export const maxDuration=60
export function POST(req:Request){return proxyDiagnostic(req,'preview')}
