import { createHash } from 'node:crypto'
import { z } from 'zod'
import { verifyOriginProxy } from '@/lib/http/origin-guard'
import { readBodyCapped } from '@/lib/http/read-body-capped'
import { clientIp } from '@/lib/http/client-ip'
import { rateLimitShared } from '@/lib/ratelimit'
import { annotateReportJson, annotateReportStream } from './report-coverage'
import { communityDiagnosticEnabled, diagnosticLeadEnabled, diagnosticServiceConfig } from './config'

const unavailable=()=>Response.json({error:'The preview is temporarily unavailable.'},{status:503})
const reportInput = z.object({
  intent: z.literal('report'),
  platform: z.enum(['github', 'discourse', 'other']),
  communityUrl: z.string().trim().min(1).max(1000),
  period: z.enum(['30d', '60d', '90d']),
}).strict()
const diagnosticInput = reportInput
const limited=()=>Response.json({error:'You have reached the preview limit. Try again later.'},{status:429})
const REPORTS_PER_NETWORK_PER_HOUR = 20
const REPORTS_PER_DAY = 300

function reportLimited(scope: 'network' | 'site', retryAfterMs: number) {
  const seconds = Math.max(1, Math.ceil(retryAfterMs / 1000))
  const totalMinutes = Math.ceil(seconds / 60)
  const hours = Math.floor(totalMinutes / 60)
  const minutes = totalMinutes % 60
  const retry = [
    hours && `${hours} hour${hours === 1 ? '' : 's'}`,
    minutes && `${minutes} minute${minutes === 1 ? '' : 's'}`,
  ].filter(Boolean).join(' and ')
  const message = scope === 'network'
    ? 'Your network has reached its community report limit.'
    : 'Community reports have reached the site-wide limit.'
  return Response.json({ error: `${message} Try again in about ${retry}.` }, {
    status: 429,
    headers: { 'Retry-After': String(seconds), 'Cache-Control': 'no-store' },
  })
}

async function withinDeadline<T>(signal:AbortSignal,work:()=>Promise<T>):Promise<T>{
  signal.throwIfAborted()
  let abort!:()=>void
  const timeout=new Promise<never>((_,reject)=>{abort=()=>reject(signal.reason);signal.addEventListener('abort',abort,{once:true})})
  try{return await Promise.race([timeout,work()])}finally{signal.removeEventListener('abort',abort)}
}
export async function proxyDiagnostic(req:Request,kind:'preview'|'lead') {
  if (!(kind==='preview'?communityDiagnosticEnabled():diagnosticLeadEnabled())) return unavailable()
  const config=diagnosticServiceConfig()
  if(!config)return unavailable()
  const denied=verifyOriginProxy(req)
  if(denied)return denied
  if(req.headers.get('sec-fetch-site')==='cross-site')return Response.json({error:'Invalid request.'},{status:403})
  const signal=AbortSignal.any([req.signal,AbortSignal.timeout(29_000)])
  try {
    const raw=await withinDeadline(signal,()=>readBodyCapped(req,8192))
    if(raw===null)return Response.json({error:'Request too large.'},{status:413})
    let body:unknown
    try{body=JSON.parse(raw)}catch{return Response.json({error:'Invalid request.'},{status:400})}
    if(!body||typeof body!=='object'||Array.isArray(body))return Response.json({error:'Invalid request.'},{status:400})
    const ip=clientIp(req)
    const limit=(key:string,max:number,window:number)=>withinDeadline(signal,()=>rateLimitShared(key,max,window))
    const input = kind === 'preview' ? diagnosticInput.safeParse(body) : undefined
    if(kind==='preview'){
      if(!input?.success)return Response.json({error:'Enter a public community URL and choose an analysis period.'},{status:400})
      const networkLimit = await limit('community-diagnostic-ip:' + ip, REPORTS_PER_NETWORK_PER_HOUR, 60 * 60_000)
      if (!networkLimit.ok) return reportLimited('network', networkLimit.retryAfterMs)
      const siteLimit = await limit('community-diagnostic-global', REPORTS_PER_DAY, 24 * 60 * 60_000)
      if (!siteLimit.ok) return reportLimited('site', siteLimit.retryAfterMs)
    }else{
      const email=(body as {email?:unknown}).email
      if(typeof email!=='string'||email.length>254||!email.trim())return Response.json({error:'Invalid email.'},{status:400})
      const key=createHash('sha256').update(email.trim().toLowerCase()).digest('hex')
      if(!(await limit('diagnostic-lead-ip:'+ip,5,60_000)).ok||!(await limit('diagnostic-lead-email:'+key,3,60*60_000)).ok||!(await limit('diagnostic-lead-global',100,24*60*60_000)).ok)return limited()
    }
    signal.throwIfAborted()
    const path=kind==='preview'?'/api/community-diagnostic':'/api/community-diagnostic-lead'
    const acceptsStream=kind==='preview'&&req.headers.get('accept')?.includes('application/x-ndjson')
    const upstream=await fetch(config.origin+path,{method:'POST',headers:{authorization:'Bearer '+config.token,'content-type':'application/json',accept:acceptsStream?'application/x-ndjson':'application/json'},body:raw,signal,redirect:'error',cache:'no-store'})
    const type=upstream.headers.get('content-type')??''
    if(!type.startsWith('application/json')&&!type.startsWith('application/x-ndjson'))return unavailable()
    if(upstream.status>=500||upstream.status===401||upstream.status===403)return unavailable()
    // Stream only the public response contract; never forward upstream headers.
    let output: BodyInit | null = upstream.body
    if (input?.success && upstream.ok && upstream.body) {
      output = type.startsWith('application/x-ndjson')
        ? annotateReportStream(upstream.body, input.data.platform, signal)
        : await annotateReportJson(upstream, input.data.platform, signal)
    }
    return new Response(output,{status:upstream.status,headers:{'Content-Type':type,'Cache-Control':'no-store, no-transform','X-Accel-Buffering':'no'}})
  }catch{return signal.aborted?Response.json({error:'The preview ran out of time.'},{status:504}):unavailable()}
}
