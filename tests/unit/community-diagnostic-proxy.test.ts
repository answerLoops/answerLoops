import {beforeEach,describe,it,expect,vi} from 'vitest'
import {proxyDiagnostic} from '@/lib/marketing/diagnostic/proxy'
import {rateLimitShared} from '@/lib/ratelimit'
vi.mock('@/lib/site',()=>({marketingSiteEnabled:()=>true}))
vi.mock('@/lib/http/origin-guard',()=>({verifyOriginProxy:()=>null}))
vi.mock('@/lib/http/client-ip',()=>({clientIp:()=> 'test-ip'}))
vi.mock('@/lib/ratelimit',()=>({rateLimitShared:vi.fn()}))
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
 it('enforces shared limits before contacting the service',async()=>{vi.mocked(rateLimitShared).mockResolvedValueOnce({ok:false,count:3,retryAfterMs:1,resetAt:new Date()});expect((await proxyDiagnostic(request(input),'preview')).status).toBe(429);expect(fetch).not.toHaveBeenCalled()})
 it.each(['discourse', 'other'])('passes a %s report through the same admission and rate limit',async platform=>{
  const report={intent:'report',platform,communityUrl:'https://forum.example.org',period:'30d'}
  expect((await proxyDiagnostic(request({...report,period:'1y'}),'preview')).status).toBe(400)
  expect(rateLimitShared).not.toHaveBeenCalled()
  vi.mocked(fetch).mockResolvedValue(new Response('{"type":"result"}', {headers:{'Content-Type':'application/x-ndjson'}}))
  expect((await proxyDiagnostic(request(report),'preview')).status).toBe(200)
  expect(rateLimitShared).toHaveBeenCalledTimes(2)
  expect(rateLimitShared).toHaveBeenCalledWith('community-diagnostic-ip:test-ip',5,60*60_000)
  expect(fetch).toHaveBeenCalledWith('https://service.example.test/api/community-diagnostic',expect.objectContaining({body:JSON.stringify(report)}))
 })
 it('streams the response without exposing service headers or token',async()=>{vi.mocked(fetch).mockResolvedValue(new Response('{"type":"result"}\n',{headers:{'Content-Type':'application/x-ndjson','X-Internal':'private'}}));const res=await proxyDiagnostic(request(input),'preview');expect(await res.text()).toContain('result');expect(res.headers.get('x-internal')).toBeNull();expect(fetch).toHaveBeenCalledWith('https://service.example.test/api/community-diagnostic',expect.objectContaining({redirect:'error',headers:expect.objectContaining({authorization:'Bearer '+token})}))})
})
