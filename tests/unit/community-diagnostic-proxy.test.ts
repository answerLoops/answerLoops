import {beforeEach,describe,it,expect,vi} from 'vitest'
import {proxyDiagnostic} from '@/lib/marketing/diagnostic/proxy'
import {rateLimitShared} from '@/lib/ratelimit'
vi.mock('@/lib/site',()=>({marketingSiteEnabled:()=>true}))
vi.mock('@/lib/http/origin-guard',()=>({verifyOriginProxy:()=>null}))
vi.mock('@/lib/http/client-ip',()=>({clientIp:()=> 'test-ip'}))
vi.mock('@/lib/ratelimit',()=>({rateLimitShared:vi.fn()}))
const token='x'.repeat(32)
const request=(body:unknown,site='same-origin')=>new Request('https://example.test/api/community-diagnostic',{method:'POST',headers:{accept:'application/x-ndjson','sec-fetch-site':site},body:JSON.stringify(body)})
beforeEach(()=>{vi.clearAllMocks();vi.stubEnv('COMMUNITY_DIAGNOSTIC_ENABLED','true');vi.stubEnv('COMMUNITY_DIAGNOSTIC_FOLLOWUP_ENABLED','true');vi.stubEnv('COMMUNITY_DIAGNOSTIC_SERVICE_TOKEN',token);vi.stubEnv('COMMUNITY_DIAGNOSTIC_SERVICE_URL','https://service.example.test');vi.mocked(rateLimitShared).mockResolvedValue({ok:true,count:1,retryAfterMs:0,resetAt:new Date()});vi.stubGlobal('fetch',vi.fn())})
describe('community preview proxy',()=>{
 it('fails closed when service configuration is absent',async()=>{vi.stubEnv('COMMUNITY_DIAGNOSTIC_SERVICE_TOKEN','');expect((await proxyDiagnostic(request({}),'preview')).status).toBe(503);expect(fetch).not.toHaveBeenCalled()})
 it('rejects cross-site and oversized requests',async()=>{expect((await proxyDiagnostic(request({},'cross-site'),'preview')).status).toBe(403);expect((await proxyDiagnostic(request({question:'x'.repeat(9000)}),'preview')).status).toBe(413);expect(fetch).not.toHaveBeenCalled()})
 it('enforces shared limits before contacting the service',async()=>{vi.mocked(rateLimitShared).mockResolvedValueOnce({ok:false,count:3,retryAfterMs:1,resetAt:new Date()});expect((await proxyDiagnostic(request({}),'preview')).status).toBe(429);expect(fetch).not.toHaveBeenCalled()})
 it('streams the response without exposing service headers or token',async()=>{vi.mocked(fetch).mockResolvedValue(new Response('{"type":"result"}\n',{headers:{'Content-Type':'application/x-ndjson','X-Internal':'private'}}));const res=await proxyDiagnostic(request({intent:'preview'}),'preview');expect(await res.text()).toContain('result');expect(res.headers.get('x-internal')).toBeNull();expect(fetch).toHaveBeenCalledWith('https://service.example.test/api/community-diagnostic',expect.objectContaining({redirect:'error',headers:expect.objectContaining({authorization:'Bearer '+token})}))})
})
