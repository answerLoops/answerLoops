import {beforeEach,describe,it,expect,vi} from 'vitest'
import {proxyDiagnostic} from '@/lib/marketing/diagnostic/proxy'
import {rateLimitShared} from '@/lib/ratelimit'
import {safeFetch} from '@/lib/http/safe-fetch'
import type {ResponseReport} from '@/lib/marketing/diagnostic/types'
vi.mock('@/lib/site',()=>({marketingSiteEnabled:()=>true}))
vi.mock('@/lib/http/origin-guard',()=>({verifyOriginProxy:()=>null}))
vi.mock('@/lib/http/client-ip',()=>({clientIp:()=> 'test-ip'}))
vi.mock('@/lib/ratelimit',()=>({rateLimitShared:vi.fn()}))
vi.mock('@/lib/http/safe-fetch',()=>({safeFetch:vi.fn()}))
const token='<local-diagnostic-service-token-for-tests>'
const input={intent:'report',platform:'discourse',communityUrl:'https://forum.example.org',period:'90d'}
const request=(body:unknown,site='same-origin')=>new Request('https://example.test/api/community-diagnostic',{method:'POST',headers:{accept:'application/x-ndjson','sec-fetch-site':site},body:JSON.stringify(body)})
beforeEach(()=>{vi.clearAllMocks();vi.stubEnv('COMMUNITY_DIAGNOSTIC_ENABLED','true');vi.stubEnv('COMMUNITY_DIAGNOSTIC_FOLLOWUP_ENABLED','true');vi.stubEnv('COMMUNITY_DIAGNOSTIC_SERVICE_TOKEN',token);vi.stubEnv('COMMUNITY_DIAGNOSTIC_SERVICE_URL','https://service.example.test');vi.mocked(rateLimitShared).mockResolvedValue({ok:true,count:1,retryAfterMs:0,resetAt:new Date()});vi.stubGlobal('fetch',vi.fn())})
describe('community preview proxy',()=>{
 it('fails closed when service configuration is absent',async()=>{vi.stubEnv('COMMUNITY_DIAGNOSTIC_SERVICE_TOKEN','');expect((await proxyDiagnostic(request({}),'preview')).status).toBe(503);expect(fetch).not.toHaveBeenCalled()})
 it('rejects cross-site and oversized requests',async()=>{expect((await proxyDiagnostic(request({},'cross-site'),'preview')).status).toBe(403);expect((await proxyDiagnostic(request({question:'x'.repeat(9000)}),'preview')).status).toBe(413);expect(fetch).not.toHaveBeenCalled()})
 it('admits only a valid report before consuming quota',async()=>{
  for(const invalid of [{...input,period:'1y'},{...input,communityUrl:' '},{...input,platform:'invalid'},{intent:'preview',question:'How do I invite a teammate?',docsUrl:'https://example.org/help/team'}])
    expect((await proxyDiagnostic(request(invalid),'preview')).status).toBe(400)
  expect(rateLimitShared).not.toHaveBeenCalled()
  expect(fetch).not.toHaveBeenCalled()
 })
 it('returns a network retry time without consuming site quota or contacting the service',async()=>{
  vi.mocked(rateLimitShared).mockResolvedValueOnce({ok:false,count:21,retryAfterMs:60_001,resetAt:new Date()})
  const response=await proxyDiagnostic(request(input),'preview')
  expect(response.status).toBe(429)
  expect(response.headers.get('Retry-After')).toBe('61')
  expect(response.headers.get('Cache-Control')).toBe('no-store')
  const {error}=await response.json()
  expect(error).toMatch(/network/i)
  expect(error).toMatch(/2 minutes/i)
  expect(rateLimitShared).toHaveBeenCalledExactlyOnceWith('community-diagnostic-ip:test-ip',20,60*60_000)
  expect(fetch).not.toHaveBeenCalled()
 })
 it('returns a site-wide retry time when a network has quota but the site does not',async()=>{
  vi.mocked(rateLimitShared)
    .mockResolvedValueOnce({ok:true,count:1,retryAfterMs:0,resetAt:new Date()})
    .mockResolvedValueOnce({ok:false,count:301,retryAfterMs:0,resetAt:new Date()})
  const response=await proxyDiagnostic(request(input),'preview')
  expect(response.status).toBe(429)
  expect(response.headers.get('Retry-After')).toBe('1')
  expect(response.headers.get('Cache-Control')).toBe('no-store')
  const {error}=await response.json()
  expect(error).toMatch(/site/i)
  expect(error).toMatch(/1 minute/i)
  expect(rateLimitShared).toHaveBeenNthCalledWith(1,'community-diagnostic-ip:test-ip',20,60*60_000)
  expect(rateLimitShared).toHaveBeenNthCalledWith(2,'community-diagnostic-global',300,24*60*60_000)
  expect(fetch).not.toHaveBeenCalled()
 })
 it.each(['github', 'discourse', 'other'])('passes a %s report through the same admission and rate limit',async platform=>{
  const report={intent:'report',platform,communityUrl:'https://forum.example.org',period:'30d'}
  expect((await proxyDiagnostic(request({...report,period:'1y'}),'preview')).status).toBe(400)
  expect(rateLimitShared).not.toHaveBeenCalled()
  vi.mocked(fetch).mockResolvedValue(new Response('{"type":"result"}', {headers:{'Content-Type':'application/x-ndjson'}}))
  expect((await proxyDiagnostic(request(report),'preview')).status).toBe(200)
  expect(rateLimitShared).toHaveBeenCalledTimes(2)
  expect(rateLimitShared).toHaveBeenNthCalledWith(1,'community-diagnostic-ip:test-ip',20,60*60_000)
  expect(rateLimitShared).toHaveBeenNthCalledWith(2,'community-diagnostic-global',300,24*60*60_000)
  expect(fetch).toHaveBeenCalledWith('https://service.example.test/api/community-diagnostic',expect.objectContaining({body:JSON.stringify(report)}))
 })
 it('keeps email follow-up on its own limits',async()=>{
  vi.mocked(fetch).mockResolvedValue(Response.json({ok:true}))
  const lead={email:'visitor@example.org'}
  expect((await proxyDiagnostic(request(lead),'lead')).status).toBe(200)
  expect(rateLimitShared).toHaveBeenCalledTimes(3)
  expect(rateLimitShared).toHaveBeenNthCalledWith(1,'diagnostic-lead-ip:test-ip',5,60_000)
  expect(rateLimitShared).toHaveBeenNthCalledWith(2,expect.stringMatching(/^diagnostic-lead-email:[a-f0-9]{64}$/),3,60*60_000)
  expect(rateLimitShared).toHaveBeenNthCalledWith(3,'diagnostic-lead-global',100,24*60*60_000)
  expect(fetch).toHaveBeenCalledWith('https://service.example.test/api/community-diagnostic-lead',expect.objectContaining({body:JSON.stringify(lead)}))
 })
 it('streams the response without exposing service headers or token',async()=>{vi.mocked(fetch).mockResolvedValue(new Response('{"type":"result"}\n',{headers:{'Content-Type':'application/x-ndjson','X-Internal':'private'}}));const res=await proxyDiagnostic(request(input),'preview');expect(await res.text()).toContain('result');expect(res.headers.get('x-internal')).toBeNull();expect(fetch).toHaveBeenCalledWith('https://service.example.test/api/community-diagnostic',expect.objectContaining({redirect:'error',headers:expect.objectContaining({authorization:'Bearer '+token})}))})

 it('keeps GitHub evidence and adds the blocked forum to the streamed result', async () => {
  const forumUrl = 'https://forum.project.example.org/'
  const supportUrl = 'https://project.example.org/support'
  const communityUrl = 'https://github.com/example/project'
  const issueSample = {
   sourceUrl: `${communityUrl}/issues`, issuesRead: 8, historiesChecked: 7,
   issuesWithReply: 6, noPublicReply: 1, medianFirstReplyMinutes: 48,
  }
  const report: ResponseReport = {
   period: '90d', startAt: '2026-09-30T00:00:00Z', endAt: '2026-12-29T00:00:00Z',
   sourceUrl: communityUrl, sampledSource: 'github', threadsRead: 11, windowsRead: 2, windowsRequested: 3,
   eligible: 4, within24h: 3, after24h: 0, noPublicReply: 1, unknown: 0,
   medianFirstReplyMinutes: 48, grade: null, examples: [], publicIssueSample: issueSample,
   supportLocation: { channel: 'Discord', evidence: 'official', sourceUrl: supportUrl },
  }
  const update = { type: 'progress', progress: { stage: 'report', report } }
  const result = {
   type: 'result',
   result: { intent: 'report', responseReport: report, question: null, questionUrl: null, answer: null,
    source: null, review: 'no-question', sampled: 11, sampleLabel: 'public threads' },
  }
  const updateLine = JSON.stringify(update) + '\n'
  const resultLine = JSON.stringify(result) + '\n'
  const encoder = new TextEncoder()
  const stream = new ReadableStream({
   start(controller) {
    controller.enqueue(encoder.encode(updateLine + resultLine.slice(0, 19)))
    controller.enqueue(encoder.encode(resultLine.slice(19)))
    controller.close()
   },
  })
  vi.mocked(fetch).mockResolvedValue(new Response(stream, { headers: { 'Content-Type': 'application/x-ndjson' } }))
  vi.mocked(safeFetch)
   .mockResolvedValueOnce(new Response(`<a href="${forumUrl}">Community forum</a>`, { headers: { 'Content-Type': 'text/html' } }))
   .mockResolvedValueOnce(new Response(null, { status: 403 }))

  const response = await proxyDiagnostic(request({ ...input, platform: 'github', communityUrl }), 'preview')
  expect(response.status).toBe(200)
  const [progressEvent, terminalEvent] = (await response.text()).trim().split('\n').map(line => JSON.parse(line))
  expect(progressEvent).toEqual(update)
  expect(terminalEvent.result.responseReport).toEqual({
   ...report,
   forumAccess: { url: forumUrl, state: 'blocked' },
  })
  expect(vi.mocked(safeFetch).mock.calls.map(([url]) => String(url))).toEqual([supportUrl, `${forumUrl}latest.json`])
 })
})
